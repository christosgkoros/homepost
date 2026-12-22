const express = require("express");
const router = express.Router();
const { isAuthenticated } = require("../auth/isAuthenticated");
const publishNote = require("../util/hugo");
// Called through the module objects so tests can replace configuredTargets and the AI helpers
const social = require("../util/social");
const ai = require("../util/ai");
const { publishingSettings, parseSettingsForm, postUrl } = require("../util/publishing");
const config = require("../config");
const { limiters } = require("../util/rateLimit");
const { installUrl } = require("../util/githubApp");

const LOGIN_ERRORS = {
  account: "That GitHub account isn't allowed to post here. Sign in with the blog owner's account.",
  state: "That sign-in link expired or didn't come from here. Try again.",
  denied: "GitHub sign-in was cancelled.",
  github: "GitHub sign-in didn't work. Try again in a moment.",
};

// Commits are authored by the signed-in user, with their GitHub noreply address
function commitAuthor(user) {
  return {
    name: user.name || user.login,
    email: `${user.githubUserId}+${user.login}@users.noreply.github.com`,
  };
}

// A new user is sent to set up the App. Once they had a repo and lost it (they uninstalled the
// App or took the repo away, see routes/webhooks.js), the composer asks them to reconnect and
// keeps what they typed instead of publishing.
// app.locals.settings is db/settings.js (set in app.js, stubbed in tests).
async function hasRepo(req, res, next) {
  try {
    req.publishing = await req.app.locals.settings.get(req.user.id);
    if (!req.publishing) return res.redirect("/setup");
    res.locals.aiEnabled = ai.aiAvailable(req.publishing, config);
    if (!req.publishing.repoId) {
      const { title = "", note = "", tags = "", source = "" } = req.body || {};
      return res.render("index", {
        title,
        note,
        tags,
        source,
        reconnectUrl: installUrl(config.github_app_slug),
      });
    }
    next();
  } catch (err) {
    next(err);
  }
}

router.get("/login", limiters.signIn, function (req, res) {
  if (req.isAuthenticated()) {
    return res.redirect("/");
  }
  res.render("login", {
    pageTitle: "Sign in",
    bodyClass: "login-page",
    error: LOGIN_ERRORS[req.query.error],
  });
});

/* GET home page. */
router.get("/", limiters.pages, isAuthenticated, hasRepo, function (req, res) {
  res.render("index", { title: "", note: "", tags: "", source: "" });
});

// Route to handle form submission
router.post("/", limiters.pages, isAuthenticated, limiters.publish, hasRepo, async (req, res) => {
  let date = new Date();

  let data = {
    title: req.body.title,
    note: req.body.note,
    date: date,
    tags: req.body.tags,
    source: req.body.source,
  };

  if (data.source === undefined) {
    data.note = "";
  }
  if (data.note === "" || data.note === undefined) {
    res.render("index", data);
  } else if (!data.title || !data.tags) {
    // Without any AI provider nothing is sent anywhere: the user fills both in
    if (!res.locals.aiEnabled) {
      return res.render("index", { ...data, error: "Enter a title and tags" });
    }
    data.title = data.title || "";
    data.tags = data.tags || "";
    try {
      const { settings } = req.app.locals;
      const provider = await ai.resolveProvider(req.publishing, config, () =>
        settings.getSecret(req.user.id, ai.AI_KEY_FIELD),
      );
      const autoFilledData = await ai.populateWithAI(data, provider);
      res.render("index", { ...autoFilledData, suggested: true });
    } catch (error) {
      const message = ai.errorMessage(error);
      console.error("AI suggestion failed:", message); //not the error: it can carry the response
      res.render("index", { ...data, error: `Could not generate title/tags: ${message}` });
    }
  } else {
    const { installationId, repoId, repoFullName } = req.publishing;
    const settings = publishingSettings(req.publishing, config);
    try {
      await publishNote(
        data,
        {
          repo: repoFullName,
          token: await req.app.locals.githubApp.repoToken({ installationId, repoId }),
          author: commitAuthor(req.user),
          branch: settings.branch,
        },
        settings,
      );
    } catch (error) {
      console.error(error);
      return res.render("index", { ...data, error: `Could not publish note: ${error.message}` });
    }
    // Drafts aren't on the site yet, so they get no link anywhere
    const link = settings.draft ? "" : postUrl(settings.urlTemplate, data.date, data.title);
    // Awaited: on Cloud Run, work left running after the response may never finish
    const posts = await social.postEverywhere(data, link, social.configuredTargets());
    res.render("success", {
      pageTitle: "Published",
      published: data,
      draft: settings.draft,
      postUrl: link,
      posts,
    });
  }
});

// Settings need the row /setup creates, but not a repo: they can be edited while reconnecting
async function hasSettings(req, res, next) {
  try {
    req.publishing = await req.app.locals.settings.get(req.user.id);
    if (!req.publishing) return res.redirect("/setup");
    next();
  } catch (err) {
    next(err);
  }
}

function renderSettings(res, values, extra = {}) {
  res.render("settings", { pageTitle: "Settings", values, ...extra });
}

router.get("/settings", limiters.pages, isAuthenticated, hasSettings, (req, res) => {
  renderSettings(res, publishingSettings(req.publishing, config), { saved: "saved" in req.query });
});

// Invalid input re-renders what was typed, with the errors, and saves nothing
router.post("/settings", limiters.pages, isAuthenticated, hasSettings, async (req, res, next) => {
  const { values, errors } = parseSettingsForm(req.body);
  if (errors.length) return renderSettings(res.status(400), values, { errors });
  try {
    await req.app.locals.settings.savePublishing(req.user.id, values);
    res.redirect("/settings?saved");
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.commitAuthor = commitAuthor;
