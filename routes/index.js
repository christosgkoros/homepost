const express = require("express");
const router = express.Router();
const { isAuthenticated } = require("../auth/isAuthenticated");
const publishNote = require("../util/hugo");
const post = require("../util/social");
const populateWithAI = require("../util/ai");
const { publishingSettings, postUrl } = require("../util/publishing");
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
  } else if (data.title === "" || data.tags === "") {
    try {
      const autoFilledData = await populateWithAI(data);
      res.render("index", { ...autoFilledData, suggested: true });
    } catch (error) {
      console.error(error);
      res.render("index", { ...data, error: `Could not generate title/tags: ${error.message}` });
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
    post(data, link);
    res.render("success", {
      pageTitle: "Published",
      published: data,
      draft: settings.draft,
      postUrl: link,
    });
  }
});

module.exports = router;
module.exports.commitAuthor = commitAuthor;
