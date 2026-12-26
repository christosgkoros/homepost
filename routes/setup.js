const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { limiters } = require("../util/rateLimit");
const {
  installUrl: appInstallUrl,
  installationSettingsUrl,
  MAX_REPOS,
  READ_TIMEOUT_MS,
} = require("../util/githubApp");
const {
  GENERATORS,
  chosenContentDir,
  defaultsFor,
  parseSetupForm,
  publishingSettings,
} = require("../util/publishing");
const { detectSite } = require("../util/siteDetection");
const { checkPosts, requiredKeys, schemaSettings } = require("../util/postCheck");
const { loadContentSchema } = require("../util/contentSchema");

// How long guessing the site type may hold up the folder step before it suggests Hugo
const DETECT_TIMEOUT_MS = READ_TIMEOUT_MS;

// What the folder step says about a detected site with no preset (util/siteDetection.js detected):
// why Other mode probably breaks its build
const DETECTED_SITES = {
  nextjs: {
    label: "Next.js",
    reason: "Next.js blogs each read their own front matter fields, often from .mdx files.",
  },
  docusaurus: {
    label: "Docusaurus",
    reason: "Docusaurus reads .md files as MDX, so a < or { in a note can break the build.",
  },
  pelican: {
    label: "Pelican",
    reason: "Pelican uses its own metadata lines, not YAML or TOML front matter.",
  },
};
const ISSUES_URL = "https://github.com/christosgkoros/homepost/issues";

// How long a page waits to learn whether the App was given all repositories
const SELECTION_TIMEOUT_MS = 3000;

// The installation's settings on GitHub, when it was given all the account's repositories, for
// the notice that suggests "Only select repositories" (views/mixins/all-repos-notice.pug).
// Advice only: undefined for "selected", without an installation, and when GitHub fails or is
// slow, which logs the status only.
async function allReposNotice(githubApp, installationId) {
  if (!installationId || typeof githubApp?.getRepositorySelection !== "function") return undefined;
  try {
    const selection = await githubApp.getRepositorySelection(installationId, {
      signal: AbortSignal.timeout(SELECTION_TIMEOUT_MS),
    });
    return selection === "all"
      ? { settingsUrl: installationSettingsUrl(installationId) }
      : undefined;
  } catch (err) {
    console.error(`Installation lookup failed: ${err.status || "no response"}`);
    return undefined;
  }
}

// Connecting the blog: install the GitHub App, pick the one repo notes are committed to, then
// the folder inside it they go to
function createSetupRouter({ config, settings, githubApp }) {
  const router = express.Router();
  router.use(limiters.pages, isAuthenticated);

  router.get("/", async (req, res, next) => {
    try {
      //read per request: /setup/local can create the App after start
      const installUrl = appInstallUrl(config.github_app_slug);
      const current = await settings.get(req.user.id);
      // What installing grants, before GitHub's own install page
      if (!current?.installationId) {
        return res.render("connect", {
          pageTitle: "Connect your blog",
          heading: "Install the Homepost GitHub App",
          points: [
            "Homepost will be able to write files to the one repository you pick, and nothing else.",
            "No GitHub token is stored.",
          ],
          continueHref: installUrl,
          // Every page needs the blog, so cancelling here means signing out
          cancelAction: "/auth/logout",
          cancelLabel: "Cancel and sign out",
        });
      }
      const [{ repos, capped }, allRepos] = await Promise.all([
        githubApp.listRepos(current.installationId),
        allReposNotice(githubApp, current.installationId),
      ]);
      if (repos.length === 1) {
        await settings.saveRepo(req.user.id, repos[0]);
        return res.redirect("/setup/content");
      }
      res.render("setup", {
        pageTitle: "Choose your blog",
        repos,
        capped,
        maxRepos: MAX_REPOS.toLocaleString("en"),
        installUrl,
        allRepos,
      });
    } catch (err) {
      next(err);
    }
  });

  // The App's setup URL: GitHub sends the user here after they install or reconfigure it
  router.get("/github", async (req, res, next) => {
    const installationId = req.query.installation_id;
    if (typeof installationId !== "string" || !/^\d{1,20}$/.test(installationId)) {
      return res.redirect("/setup");
    }
    try {
      // installation_id comes from the URL, so only accept an installation on the user's own account
      const account = await githubApp.getInstallationAccount(installationId);
      if (account.type !== "User" || String(account.id) !== String(req.user.githubUserId)) {
        return res.status(403).render("error", {
          status: 403,
          message: "Install the app on your own GitHub account, then try again.",
          error: {},
        });
      }
      await settings.saveInstallation(req.user.id, installationId);
      res.redirect("/setup");
    } catch (err) {
      next(err);
    }
  });

  router.post("/", async (req, res, next) => {
    try {
      const current = await settings.get(req.user.id);
      if (!current?.installationId) return res.redirect("/setup");
      const { repos } = await githubApp.listRepos(current.installationId);
      const repo = repos.find((r) => String(r.id) === req.body.repo_id);
      if (!repo) return res.redirect("/setup");
      await settings.saveRepo(req.user.id, repo);
      res.redirect("/setup/content");
    } catch (err) {
      next(err);
    }
  });

  // The site type the repo looks like (util/siteDetection.js), or Hugo, as before detection,
  // when GitHub fails or is slow
  async function suggestSite(current) {
    try {
      const { installationId, repoId, repoFullName } = current;
      const reader = await githubApp.repoReader(
        { installationId, repoId, repoFullName },
        { signal: AbortSignal.timeout(DETECT_TIMEOUT_MS) },
      );
      const site = await detectSite(reader);
      if (site.generator !== "astro") return site;
      // Astro's keys follow its content schema, read as text, for the default folder
      const config = await loadContentSchema(reader, defaultsFor("astro").contentDir).catch(
        () => null,
      );
      return config?.schema
        ? { ...site, schemaPath: config.path, schemaKeys: schemaSettings(config.schema) }
        : site;
    } catch {
      return { generator: "hugo" };
    }
  }

  // "Check against my posts" (util/postCheck.js) with the settings just saved, so the first note
  // is already checked for the keys the site needs. A failure is silent and saves nothing.
  async function saveRequiredKeys(userId) {
    try {
      const current = await settings.get(userId);
      const publishing = publishingSettings(current, config);
      const { installationId, repoId, repoFullName } = current;
      const reader = await githubApp.repoReader(
        { installationId, repoId, repoFullName, branch: publishing.branch },
        { signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
      );
      const result = await checkPosts(reader, publishing);
      await settings.saveRequiredKeys(userId, requiredKeys(result));
    } catch {
      console.error("Post check after setup failed");
    }
  }

  // "Where should notes go?": needs a repo, so anyone without one starts over at /setup
  function renderContentStep(req, res, current, form, errors) {
    res.render("setup-content", {
      pageTitle: "Where should notes go?",
      repoFullName: current.repoFullName,
      generators: GENERATORS,
      ...form,
      errors,
    });
  }

  router.get("/content", async (req, res, next) => {
    try {
      const current = await settings.get(req.user.id);
      if (!current?.repoId) return res.redirect("/setup");
      const site = await suggestSite(current);
      // A folder saved before (reconnecting) is kept while the site type stays the same
      const saved = publishingSettings(current, config).generator === site.generator;
      const detectedSite = DETECTED_SITES[site.detected];
      renderContentStep(req, res, current, {
        generator: site.generator,
        detectedSite,
        issuesUrl: ISSUES_URL,
        value:
          saved && current.contentDir ? current.contentDir : defaultsFor(site.generator).contentDir,
        imageUrl: site.imageUrl || "",
        urlTemplate: site.urlTemplate || "",
        siteSkipsDrafts: Boolean(site.siteSkipsDrafts),
        hexoDeploys: Boolean(site.hexoDeploys),
        zolaNoTags: Boolean(site.zolaNoTags),
        schemaPath: site.schemaPath,
        schemaKeys: site.schemaKeys,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/content", async (req, res, next) => {
    try {
      const current = await settings.get(req.user.id);
      if (!current?.repoId) return res.redirect("/setup");
      const { values, errors } = parseSetupForm(req.body);
      if (errors.length) {
        res.status(400);
        const text = (name) => (typeof req.body[name] === "string" ? req.body[name] : "");
        return renderContentStep(
          req,
          res,
          current,
          {
            generator: values.generator,
            value: chosenContentDir(req.body),
            imageUrl: text("image_url"),
            urlTemplate: text("url_template"),
            siteSkipsDrafts: text("site_skips_drafts") === "on",
            hexoDeploys: text("hexo_deploys") === "on",
            zolaNoTags: text("zola_no_tags") === "on",
            // Astro's schema keys, as parseSetupForm checked them
            schemaKeys: text("schema_read") === "on" ? { ...values, fromSchema: [] } : undefined,
          },
          errors,
        );
      }
      await settings.saveSetup(req.user.id, values);
      await saveRequiredKeys(req.user.id);
      res.redirect("/");
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createSetupRouter, allReposNotice };
