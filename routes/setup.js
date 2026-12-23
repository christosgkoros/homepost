const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { limiters } = require("../util/rateLimit");
const { installUrl: appInstallUrl } = require("../util/githubApp");
const {
  chosenContentDir,
  contentDirError,
  contentDirOptions,
  suggestedContentDir,
} = require("../util/publishing");

const LISTING_ERROR = "Couldn't read the repository's folders. Type the folder notes go to.";

// The repo's content/ folders for the folder choice. A failed listing is a message only: the
// form falls back to a text field. The error carries GitHub's status, never a body or token.
async function loadContentFolders(githubApp, row) {
  try {
    const folders = await githubApp.listContentFolders({
      installationId: row.installationId,
      repoId: row.repoId,
      repoFullName: row.repoFullName,
      branch: row.branch || "",
    });
    return { folders, listingError: null };
  } catch (err) {
    console.error(`Listing content folders failed: ${err.message}`);
    return { folders: [], listingError: LISTING_ERROR };
  }
}

// Connecting the blog: install the GitHub App, pick the one repo notes are committed to, then
// the folder inside it they go to
function createSetupRouter({ config, settings, githubApp }) {
  const router = express.Router();
  router.use(limiters.pages, isAuthenticated);

  const installUrl = appInstallUrl(config.github_app_slug);

  router.get("/", async (req, res, next) => {
    try {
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
      const repos = await githubApp.listRepos(current.installationId);
      if (repos.length === 1) {
        await settings.saveRepo(req.user.id, repos[0]);
        return res.redirect("/setup/content");
      }
      res.render("setup", { pageTitle: "Choose your blog", repos, installUrl });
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
      const repos = await githubApp.listRepos(current.installationId);
      const repo = repos.find((r) => String(r.id) === req.body.repo_id);
      if (!repo) return res.redirect("/setup");
      await settings.saveRepo(req.user.id, repo);
      res.redirect("/setup/content");
    } catch (err) {
      next(err);
    }
  });

  // "Where should notes go?": needs a repo, so anyone without one starts over at /setup
  async function renderContentStep(req, res, current, { value, errors } = {}) {
    const { folders, listingError } = await loadContentFolders(githubApp, current);
    res.render("setup-content", {
      pageTitle: "Where should notes go?",
      repoFullName: current.repoFullName,
      folders: contentDirOptions(folders),
      listingError,
      value: value ?? suggestedContentDir(current.contentDir),
      errors,
    });
  }

  router.get("/content", async (req, res, next) => {
    try {
      const current = await settings.get(req.user.id);
      if (!current?.repoId) return res.redirect("/setup");
      await renderContentStep(req, res, current);
    } catch (err) {
      next(err);
    }
  });

  router.post("/content", async (req, res, next) => {
    try {
      const current = await settings.get(req.user.id);
      if (!current?.repoId) return res.redirect("/setup");
      const contentDir = chosenContentDir(req.body);
      const error = contentDirError(contentDir);
      if (error) {
        res.status(400);
        return await renderContentStep(req, res, current, { value: contentDir, errors: [error] });
      }
      await settings.saveContentDir(req.user.id, contentDir);
      res.redirect("/");
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createSetupRouter, loadContentFolders };
