const express = require("express");
const router = express.Router();
const { isAuthenticated } = require("../auth/isAuthenticated");
const publishNote = require("../util/hugo");
const post = require("../util/social");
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

// The user's AI provider, with the decrypted key, for a server-side call only
async function aiSettings(req) {
  const { aiBaseUrl, aiModel, blogDescription } = req.publishing;
  const record = await req.app.locals.settings.getSecret(req.user.id, ai.AI_KEY_FIELD);
  const apiKey = record
    ? await req.app.locals.secrets.decryptSecret(req.user.id, ai.AI_KEY_FIELD, record)
    : "";
  return { baseUrl: aiBaseUrl, model: aiModel, blogDescription, apiKey };
}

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
    res.locals.aiEnabled = ai.isConfigured({
      baseUrl: req.publishing.aiBaseUrl,
      model: req.publishing.aiModel,
    });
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
    // Without an AI provider nothing is sent anywhere: the user fills both in
    if (!res.locals.aiEnabled) {
      return res.render("index", { ...data, error: "Enter a title and tags to publish." });
    }
    data.title = data.title || "";
    data.tags = data.tags || "";
    try {
      const autoFilledData = await ai.populateWithAI(data, await aiSettings(req));
      res.render("index", { ...autoFilledData, suggested: true });
    } catch (error) {
      const message = ai.errorMessage(error);
      console.error("AI suggestion failed:", message);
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
    post(data, link);
    res.render("success", {
      pageTitle: "Published",
      published: data,
      draft: settings.draft,
      postUrl: link,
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

// The stored key is never sent back: the page only gets "…" and its last 4 characters
async function keyMask(req) {
  const record = await req.app.locals.settings.getSecret(req.user.id, ai.AI_KEY_FIELD);
  if (!record) return "";
  try {
    const key = await req.app.locals.secrets.decryptSecret(req.user.id, ai.AI_KEY_FIELD, record);
    return ai.maskKey(key);
  } catch {
    return "…";
  }
}

// `extra` may replace `values` (publishing) or `aiValues` with what was typed
async function renderSettings(req, res, extra = {}) {
  const { aiBaseUrl, aiModel, blogDescription } = req.publishing;
  res.render("settings", {
    pageTitle: "Settings",
    values: publishingSettings(req.publishing, config),
    aiValues: { aiBaseUrl, aiModel, blogDescription },
    aiKeyMask: await keyMask(req),
    maxDescription: ai.MAX_DESCRIPTION,
    ...extra,
  });
}

router.get("/settings", limiters.pages, isAuthenticated, hasSettings, async (req, res, next) => {
  try {
    await renderSettings(req, res, { saved: "saved" in req.query });
  } catch (err) {
    next(err);
  }
});

// Invalid input re-renders what was typed, with the errors, and saves nothing
router.post("/settings", limiters.pages, isAuthenticated, hasSettings, async (req, res, next) => {
  const { values, errors } = parseSettingsForm(req.body);
  try {
    if (errors.length) return await renderSettings(req, res.status(400), { values, errors });
    await req.app.locals.settings.savePublishing(req.user.id, values);
    res.redirect("/settings?saved");
  } catch (err) {
    next(err);
  }
});

// An empty key field keeps the stored key; Remove deletes it
router.post(
  "/settings/ai",
  limiters.pages,
  isAuthenticated,
  hasSettings,
  async (req, res, next) => {
    const { values, key, removeKey, errors } = ai.parseAiForm(req.body);
    try {
      if (errors.length) {
        return await renderSettings(req, res.status(400), { aiValues: values, aiErrors: errors });
      }
      const { settings, secrets } = req.app.locals;
      if (key) {
        const record = await secrets.encryptSecret(req.user.id, ai.AI_KEY_FIELD, key);
        await settings.saveSecret(req.user.id, ai.AI_KEY_FIELD, record);
      } else if (removeKey) {
        await settings.deleteSecret(req.user.id, ai.AI_KEY_FIELD);
      }
      await settings.saveAi(req.user.id, values);
      res.redirect("/settings?saved");
    } catch (err) {
      next(err);
    }
  },
);

// Tests what is in the form, without saving it, with one small call. An empty key field uses the
// saved key; the typed key is not echoed back.
router.post(
  "/settings/ai/test",
  limiters.pages,
  isAuthenticated,
  limiters.publish,
  hasSettings,
  async (req, res, next) => {
    const { values, key, removeKey, errors } = ai.parseAiForm(req.body);
    try {
      if (errors.length) {
        return await renderSettings(req, res.status(400), { aiValues: values, aiErrors: errors });
      }
      const saved = await aiSettings(req);
      const aiTest = await ai.testConnection({
        baseUrl: values.aiBaseUrl,
        model: values.aiModel,
        apiKey: key || (removeKey ? "" : saved.apiKey),
      });
      await renderSettings(req, res, { aiValues: values, aiTest });
    } catch (err) {
      next(err);
    }
  },
);

module.exports = router;
module.exports.commitAuthor = commitAuthor;
