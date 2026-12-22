const express = require("express");
const router = express.Router();
const { isAuthenticated } = require("../auth/isAuthenticated");
const publishNote = require("../util/hugo");
const post = require("../util/social");
const populateWithAI = require("../util/ai");
const { publishingSettings, parseSettingsForm, postUrl } = require("../util/publishing");
const config = require("../config");
const { limiters } = require("../util/rateLimit");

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

// Until the user has installed the App and picked a repo, send them to set it up.
// app.locals.settings is db/settings.js (set in app.js, stubbed in tests).
async function hasRepo(req, res, next) {
  try {
    req.publishing = await req.app.locals.settings.get(req.user.id);
    if (!req.publishing?.repoId) return res.redirect("/setup");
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
    const publishing = publishingSettings(req.publishing, config);
    try {
      const { installationId, repoId, repoFullName } = req.publishing;
      await publishNote(
        data,
        {
          repo: repoFullName,
          token: await req.app.locals.githubApp.repoToken({ installationId, repoId }),
          author: commitAuthor(req.user),
          branch: publishing.branch,
        },
        publishing,
      );
    } catch (error) {
      console.error(error);
      return res.render("index", { ...data, error: `Could not publish note: ${error.message}` });
    }
    // A draft has no public page yet, so it gets no link
    const link = publishing.draft ? "" : postUrl(publishing.urlTemplate, data.date, data.title);
    post(data, link);
    res.render("success", {
      pageTitle: "Published",
      published: data,
      draft: publishing.draft,
      postUrl: link,
    });
  }
});

function renderSettings(res, values, extra = {}) {
  res.render("settings", { pageTitle: "Settings", values, ...extra });
}

router.get("/settings", limiters.pages, isAuthenticated, hasRepo, (req, res) => {
  renderSettings(res, publishingSettings(req.publishing, config), { saved: "saved" in req.query });
});

router.post("/settings", limiters.pages, isAuthenticated, hasRepo, async (req, res, next) => {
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
