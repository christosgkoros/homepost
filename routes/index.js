const express = require("express");
const router = express.Router();
const { isAuthenticated } = require("../auth/isAuthenticated");
const publishNote = require("../util/hugo");
const social = require("../util/social");
const { hasMedia } = require("../util/mastodon");
// Called through the module object so tests can replace populateWithAI
const ai = require("../util/ai");
const {
  DEFAULT_CONTENT_DIR,
  GENERATORS,
  DATE_KEYS,
  TAGS_KEYS,
  DESCRIPTION_KEYS,
  defaultsFor,
  offersToml,
  switchNotice,
  publishingSettings,
  parseSettingsForm,
  formatFrontMatterFields,
  supportsDrafts,
  pathLayouts,
  postUrl,
  suggestedContentDir,
  imageDirError,
  imageUrlError,
} = require("../util/publishing");
const config = require("../config");
const { limiters } = require("../util/rateLimit");
const { installUrl, READ_TIMEOUT_MS } = require("../util/githubApp");
const { allReposNotice } = require("./setup");
const { checkPosts, requiredKeys, missingKeys, TYPE_NAMES } = require("../util/postCheck");
const { openRouterStatus, BLOG_DESCRIPTION_MAX } = require("./openrouter");
const { blueskySessions, blueskyOffered, loopbackAddressHint } = require("./bluesky");
const { noteCounters } = require("../util/postLimits");
const { REPO_URL } = require("../util/version");
const { callbackMismatch } = require("../util/localGitHubApp");
const { MAX_IMAGES, imageLocation } = require("../util/images");
const { sharedNote } = require("../util/share");
const { demoVideo } = require("../util/demoVideo");

const origin = (req) => `${req.protocol}://${req.get("host")}`;

// The public pages' <link rel="canonical"> (views/layout.pug): path on PUBLIC_URL, or none without it
const canonicalUrl = (path) => (config.public_url ? config.public_url + path : undefined);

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
    // Every render of the composer, re-renders included, keeps this note's draft choice. Sites
    // that can't have drafts (supportsDrafts) get no box, and a posted draft=on is ignored.
    const { generator, draft, siteSkipsDrafts } = publishingSettings(req.publishing, config);
    res.locals.drafts = supportsDrafts(generator, siteSkipsDrafts);
    // The help text under the box names the key that keeps a draft off this site
    const DRAFT_KEYS = {
      jekyll: "published: false",
      hexo: "published: false",
      eleventy: "draft: true",
    };
    res.locals.draftKey = DRAFT_KEYS[generator] || "draft = true";
    res.locals.draft = res.locals.drafts && chosenDraft(req, draft);
    res.locals.aiEnabled = await hasAi(req);
    if (!req.publishing.repoId) {
      const { title = "", note = "", tags = "" } = req.body || {};
      return res.render("index", {
        title,
        note,
        tags,
        reconnectUrl: installUrl(config.github_app_slug),
      });
    }
    // Nobody publishes into a folder they didn't pick
    if (!req.publishing.contentDir) return res.redirect("/setup/content");
    // The composer shows a counter for each network the user has connected
    const networks = [];
    if (await hasMastodon(req)) networks.push("Mastodon");
    if (await hasBluesky(req)) networks.push("Bluesky");
    res.locals.noteCounters = (note) => noteCounters(note, networks);
    res.locals.networks = networks;
    next();
  } catch (err) {
    next(err);
  }
}

// Suggestions need the user's OpenRouter key; without one the composer has no AI. The key isn't
// decrypted here, only when a suggestion is requested.
async function hasAi(req) {
  try {
    return await req.app.locals.settings.hasOpenRouterKey(req.user.id);
  } catch (err) {
    console.error(`OpenRouter key lookup failed: ${err.message}`);
    return false;
  }
}

// app.locals.mastodonStore is db/mastodon.js and mastodonClient util/mastodon.js (set in app.js)
async function hasMastodon(req) {
  try {
    return Boolean(await req.app.locals.mastodonStore.getConnection(req.user.id));
  } catch (err) {
    console.error(`Mastodon lookup failed: ${err.message}`);
    return false;
  }
}

// Where Bluesky isn't offered (no client, or no key off 127.0.0.1), nothing is posted to Bluesky
async function hasBluesky(req) {
  if (!blueskyOffered(req)) return false;
  try {
    return Boolean(await req.app.locals.blueskyStore.getConnection(req.user.id));
  } catch (err) {
    console.error(`Bluesky lookup failed: ${err.message}`);
    return false;
  }
}

// Records when a connection was last used, for /account. The action already happened, so a
// failure here is logged (without the error, which may quote SQL values) and swallowed.
async function recordUse(what, mark) {
  try {
    await mark();
  } catch {
    console.error(`Recording the last use of ${what} failed`);
  }
}

// Bluesky, for users who connected it; nothing where Bluesky isn't offered
async function blueskyTargets(req) {
  if (!blueskyOffered(req)) return [];
  const sessions = blueskySessions(req);
  const getSession = () => sessions.getBlueskySession(req.user.id, origin(req));
  return social.blueskyTargets(req.user.id, { store: req.app.locals.blueskyStore, getSession });
}

// How long a page waits to learn whether the repo is public before showing no warning
const VISIBILITY_TIMEOUT_MS = 3000;

// Whether anyone can read this user's drafts on GitHub (the repo is public), for the warning next
// to the draft options. Only asked where drafts are offered (drafts) and a repo is connected. A
// failure or a slow answer shows no warning and blocks nothing; only the status is logged.
async function draftsArePublic(req, drafts) {
  const { installationId, repoId, repoFullName } = req.publishing;
  if (!drafts || !repoId) return false;
  try {
    return await req.app.locals.githubApp.repoIsPublic(
      { installationId, repoId, repoFullName },
      { signal: AbortSignal.timeout(VISIBILITY_TIMEOUT_MS) },
    );
  } catch (err) {
    console.error(`Repository visibility lookup failed: ${err.status || "no response"}`);
    return false;
  }
}

// Renders the composer, with the public drafts warning when it applies
async function renderComposer(req, res, locals) {
  res.locals.publicDrafts = await draftsArePublic(req, res.locals.drafts);
  res.render("index", locals);
}

// Whether this note is a draft. The composer marks its form with draftChoice and sends draft=on
// when the box is ticked; the box starts from the draft setting. A form without the mark, and
// the composer before anything was sent, use the setting.
function chosenDraft(req, byDefault) {
  if (!req.body?.draftChoice) return byDefault;
  return req.body.draft === "on";
}

const NETWORKS = ["Mastodon", "Bluesky"];

// The networks to share this note on. The composer marks its form with shareChoice and sends a
// share value per ticked box; only networks hasRepo found connected count, so a crafted value
// can't turn on another one. A form without the mark (no boxes were shown) shares everywhere:
// a network the user hasn't connected has nothing to post to.
function chosenNetworks(req, connected) {
  if (!req.body.shareChoice) return NETWORKS;
  const share = [].concat(req.body.share ?? []);
  return connected.filter((network) => share.includes(network));
}

// Posts to the chosen networks the user has connected. A network that wasn't chosen is never
// looked up, so its token isn't decrypted. The note is already committed, so nothing here may
// fail the publish: a failure shows up as a failed post on the success page. photos are the
// committed photos ({ bytes, type, alt }), handed to every network.
async function shareNote(req, data, link, share, photos = []) {
  const { mastodonStore: store, mastodonClient: client } = req.app.locals;
  const failed = [];
  // A lookup that fails is a failed post on that network only
  async function lookup(network, load) {
    try {
      return await load();
    } catch (err) {
      console.error(`${network} lookup failed: ${err.message}`);
      failed.push({ network, ok: false, error: "Could not load your connection" });
      return [];
    }
  }
  const targets = [];
  if (share.includes("Mastodon")) {
    const mastodon = () => social.userTargets(req.user.id, { store, client });
    targets.push(...(await lookup("Mastodon", mastodon)));
  }
  if (share.includes("Bluesky")) {
    targets.push(...(await lookup("Bluesky", () => blueskyTargets(req))));
  }
  // Awaited: on Cloud Run, work left running after the response may never finish
  const posts = [...failed, ...(await social.postEverywhere(data, link, targets, { photos }))];
  if (posts.some((post) => post.network === "Mastodon" && post.ok)) {
    await recordUse("Mastodon", () => store.markUsed(req.user.id));
  }
  return posts;
}

// The composer's photo slots: photo_<n> with its alt text alt_<n> (views/index.pug)
const PHOTO_SLOTS = Array.from({ length: MAX_IMAGES }, (_, i) => i + 1);

// [{ buffer, alt, slot }] in slot order, from the files util/multipart.js parsed; a slot without a
// file is skipped, and a file in no slot is ignored. The body references a slot as photo:<slot>.
function chosenPhotos(req, text) {
  const files = req.files || [];
  return PHOTO_SLOTS.flatMap((n) => {
    const file = files.find(({ field }) => field === `photo_${n}`);
    return file ? [{ buffer: file.buffer, alt: text(`alt_${n}`), slot: n }] : [];
  });
}

// Fills whichever of data's title and tags is empty with the user's OpenRouter key (hasRepo has
// set res.locals.aiEnabled). Resolves to { data, suggested } or, with a writer-facing message,
// { status, error }. Only the error's message is logged or returned, never the response.
async function suggestTitleAndTags(req, res, data) {
  // Without AI nothing is sent anywhere
  if (!res.locals.aiEnabled) {
    return { status: 409, error: "Connect OpenRouter in Settings to get suggestions" };
  }
  if (data.title && data.tags) return { data, suggested: false };
  try {
    const apiKey = await req.app.locals.settings.getOpenRouterKey(req.user.id);
    const { aiModel: model, blogDescription } = req.publishing;
    const filled = await ai.populateWithAI(data, { apiKey, model, blogDescription });
    if (apiKey) {
      await recordUse("OpenRouter", () => req.app.locals.settings.markOpenRouterUsed(req.user.id));
    }
    return { data: filled, suggested: true };
  } catch (error) {
    const message = ai.errorMessage(error);
    console.error(`AI suggestion failed: ${message}`);
    return { status: 502, error: `Could not generate title/tags: ${message}` };
  }
}

// The composer's script asks here so the page, and the photos in it, stay as they are. It takes
// JSON or a urlencoded form; a multipart body (photos) is refused unread, before hasRepo.
function noMultipart(req, res, next) {
  if (!req.is("multipart/form-data")) return next();
  res.status(415).json({ error: "Send the body, title and tags without photos." });
}

router.get("/login", limiters.signIn, function (req, res) {
  if (req.isAuthenticated()) {
    return res.redirect("/");
  }
  res.render("login", {
    pageTitle: "Sign in",
    bodyClass: "login-page",
    canonicalUrl: canonicalUrl("/login"),
    error: LOGIN_ERRORS[req.query.error],
    // its message links the terms page's abuse contact, so the view writes it out
    suspended: req.query.error === "suspended",
    // signing in fails until the App's callback URL is updated, so it is said here too
    callbackMismatch: callbackMismatch(config, origin(req)),
  });
});

// Signed-out visitors get the public landing page instead of a redirect to /login
function landingIfSignedOut(req, res, next) {
  if (req.isAuthenticated()) return next();
  res.render("landing", {
    bodyClass: "landing-page",
    publicUrl: config.public_url,
    canonicalUrl: canonicalUrl("/"),
    sourceUrl: REPO_URL,
    securityUrl: `${REPO_URL}/blob/main/SECURITY.md`,
    sample: publishNote.sampleNoteFile(),
    demo: demoVideo(),
  });
}

// What the public privacy and terms pages share: the links and the contact address (CONTACT_EMAIL,
// or the repository's issues while it is empty)
const policyPageLocals = () => ({
  sourceUrl: REPO_URL,
  securityUrl: `${REPO_URL}/blob/main/SECURITY.md`,
  contactEmail: config.contact_email,
});

// The public privacy page, the same signed in or out
router.get("/privacy", limiters.pages, (req, res) => {
  res.render("privacy", {
    pageTitle: "Privacy",
    canonicalUrl: canonicalUrl("/privacy"),
    ...policyPageLocals(),
  });
});

// The public terms of use, the same signed in or out
router.get("/terms", limiters.pages, (req, res) => {
  res.render("terms", {
    pageTitle: "Terms of use",
    canonicalUrl: canonicalUrl("/terms"),
    ...policyPageLocals(),
  });
});

/* GET home page. */
router.get("/", limiters.pages, landingIfSignedOut, hasRepo, async function (req, res) {
  await renderComposer(req, res, {
    title: "",
    note: "",
    tags: "",
    share: res.locals.networks,
    //a share POST that reached the server (routes/shareTarget.js) before the service worker was there
    shareAgain: req.query.share === "reopen",
  });
});

// The share target (public/site.webmanifest): opens the composer with what another app shared as
// the body. A GET that publishes nothing, so no CSRF token. Signed out, the shared note is kept in
// the session (capped by sharedNote) through sign-in, and routes/auth.js comes back here with it.
router.get(
  "/share",
  limiters.pages,
  (req, res, next) => {
    const shared = sharedNote(req.query);
    if (!req.isAuthenticated()) {
      if (!shared) return res.redirect("/login");
      req.session.sharedNote = shared;
      return req.session.save((err) => (err ? next(err) : res.redirect("/login")));
    }
    const kept = typeof req.session?.sharedNote === "string" ? req.session.sharedNote : "";
    if (req.session) delete req.session.sharedNote;
    res.locals.sharedNote = shared || kept;
    next();
  },
  hasRepo,
  async (req, res) => {
    const note = res.locals.sharedNote;
    await renderComposer(req, res, { title: "", note, tags: "", share: res.locals.networks });
  },
);

// Route to handle form submission
router.post("/", limiters.pages, isAuthenticated, limiters.publish, hasRepo, async (req, res) => {
  const text = (name) => (typeof req.body[name] === "string" ? req.body[name] : "");
  // Every re-render below keeps the boxes the user ticked
  const share = chosenNetworks(req, res.locals.networks);
  res.locals.share = share;
  // Every re-render keeps the alt texts, but a page can't be given its files back, so it says
  // that the photos must be added again
  const images = chosenPhotos(req, text);
  res.locals.photoAlts = PHOTO_SLOTS.map((n) => text(`alt_${n}`));
  res.locals.photosLost = images.length;
  const data = {
    // A blank title is no title: the note is untitled
    title: text("title").trim() ? text("title") : "",
    note: text("note"),
    date: new Date(),
    tags: text("tags").trim() ? text("tags") : "",
  };

  // Two buttons: Suggest (only with AI) fills the empty fields, anything else publishes what is
  // there. Title and tags are optional either way.
  if (data.note === "") {
    await renderComposer(req, res, data);
  } else if (req.body.action === "suggest") {
    // Without JavaScript: the page is rendered again, so chosen photos are lost (photosLost)
    const { data: filled, error, suggested } = await suggestTitleAndTags(req, res, data);
    await renderComposer(req, res, error ? { ...data, error } : { ...filled, suggested });
  } else {
    const { installationId, repoId, repoFullName } = req.publishing;
    const draft = res.locals.draft;
    const settings = { ...publishingSettings(req.publishing, config), draft };
    // A key the site needs (saved by "Check against my posts") that this note won't be written
    // with would break the site's build: nothing is committed or shared, and the note is kept
    const { requiredKeys } = req.publishing;
    const missing = missingKeys(requiredKeys, settings, { ...data, draft });
    if (missing.length) {
      return renderComposer(req, res, {
        ...data,
        missingKeys: { source: requiredKeys.source, missing },
      });
    }
    // The photos as committed, metadata stripped, for the networks
    let photos = [];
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
        images,
        { onPhotos: (committed) => (photos = committed) },
      );
    } catch (error) {
      if (!(error instanceof publishNote.ImageError)) console.error(error);
      return renderComposer(req, res, {
        ...data,
        error: `Could not publish note: ${error.message}`,
      });
    }
    await recordUse("the blog repo", () => req.app.locals.settings.markRepoUsed(req.user.id));
    // Drafts aren't on the site yet, so they get no link and aren't shared anywhere
    const link = draft ? "" : postUrl(settings.urlTemplate, data.date, data.title, data.note);
    const posts = draft ? [] : await shareNote(req, data, link, share, photos);
    res.render("success", {
      pageTitle: draft ? "Saved as a draft" : "Published",
      published: data,
      draft,
      postUrl: link,
      posts,
      photos: images.length,
      photosWithoutAlt: images.filter((image) => !image.alt.trim()).length,
    });
  }
});

// Suggest from the composer's script: { note, title, tags } in, { title, tags } or { error } out
router.post(
  "/suggest",
  limiters.pages,
  isAuthenticated,
  limiters.publish,
  noMultipart,
  hasRepo,
  async (req, res) => {
    const text = (name) => (typeof req.body?.[name] === "string" ? req.body[name] : "");
    const data = {
      title: text("title").trim() ? text("title") : "",
      note: text("note"),
      tags: text("tags").trim() ? text("tags") : "",
    };
    if (data.note === "") return res.status(400).json({ error: "Write the body first." });
    const { data: filled, status, error } = await suggestTitleAndTags(req, res, data);
    if (error) return res.status(status).json({ error });
    res.json({ title: filled.title, tags: filled.tags });
  },
);

// Settings need the row /setup creates, but not a repo: they can be edited while reconnecting
async function hasSettings(req, res, next) {
  try {
    req.publishing = await req.app.locals.settings.get(req.user.id);
    if (!req.publishing) return res.redirect("/setup");
    req.mastodonConnection = await req.app.locals.mastodonStore.getConnection(req.user.id);
    req.openrouter = await openRouterStatus(req);
    // No Bluesky section where Bluesky isn't offered; on localhost, a pointer to 127.0.0.1
    req.bluesky = blueskyOffered(req)
      ? { connection: await req.app.locals.blueskyStore.getConnection(req.user.id) }
      : null;
    req.blueskyHint = loopbackAddressHint(req);
    next();
  } catch (err) {
    next(err);
  }
}

// Outcomes of routes/mastodon.js, which redirects to /settings?mastodon=<outcome>
const MASTODON_ERRORS = {
  instance: "Enter a Mastodon instance such as mastodon.social.",
  state: "That Mastodon link expired or didn't come from here. Try again.",
  denied: "Mastodon access wasn't granted, so nothing was connected.",
  failed: "Couldn't connect to Mastodon. Check the instance and try again in a moment.",
};
const MASTODON_NOTICES = {
  connected: "Mastodon connected.",
  disconnected: "Mastodon disconnected.",
};

// Outcomes of routes/openrouter.js, which redirects to /settings?openrouter=<outcome>
const OPENROUTER_ERRORS = {
  state: "OpenRouter wasn't connected: the link expired, didn't come from here, or was cancelled.",
  failed: "Couldn't connect to OpenRouter. Try again in a moment.",
  model: "Choose a model from the list. Nothing was saved.",
  description: "Keep the blog description to 300 characters or fewer. Nothing was saved.",
  models:
    "Couldn't load OpenRouter's models, so the model wasn't changed and nothing was saved. Try again in a moment.",
};
const OPENROUTER_NOTICES = {
  saved: "AI settings saved.",
  connected: "OpenRouter connected.",
  disconnected: "OpenRouter disconnected. Revoke the key on OpenRouter too.",
};

// Outcomes of routes/bluesky.js, which redirects to /settings?bluesky=<outcome>
const BLUESKY_ERRORS = {
  handle: "Enter a Bluesky handle such as you.bsky.social that points to your account.",
  scope:
    "Your Bluesky server doesn't support post-only access yet, so nothing was connected. " +
    "Homepost won't ask for full access to your account.",
  state: "That Bluesky link expired or didn't come from here. Try again.",
  denied: "Bluesky access wasn't granted, so nothing was connected.",
  account: "You signed in to a different Bluesky account than the handle you entered. Try again.",
  failed: "Couldn't connect to Bluesky. Check the handle and try again in a moment.",
};
const BLUESKY_NOTICES = {
  connected: "Bluesky connected.",
  disconnected: "Bluesky disconnected.",
};

const pick = (table, outcome) => (Object.hasOwn(table, outcome) ? table[outcome] : undefined);

// Where today's first photo of a post called "My post" would go and how it would be linked,
// outside a page bundle; undefined while either field is invalid. Empty fields mean the
// generator's defaults.
function photoExample({ imageDir, imageUrl }, defaults, date = new Date()) {
  if (imageDirError(imageDir) || imageUrlError(imageUrl)) return undefined;
  const options = {
    imageDir: imageDir || defaults.imageDir,
    imageUrl: imageUrl || defaults.imageUrl,
  };
  return imageLocation("post.md", date, "my-post-1.jpg", options);
}

async function renderSettings(req, res, values, extra = {}) {
  const outcome = req.query.mastodon;
  const openrouterOutcome = req.query.openrouter;
  const contentDir = values.contentDir ?? suggestedContentDir(req.publishing.contentDir);
  const defaults = defaultsFor(values.generator);
  const drafts = supportsDrafts(values.generator, values.siteSkipsDrafts);
  const [publicDrafts, allRepos] = await Promise.all([
    draftsArePublic(req, drafts),
    allReposNotice(req.app.locals.githubApp, req.publishing.installationId),
  ]);
  res.render("settings", {
    allRepos,
    pageTitle: "Settings",
    values: { ...values, contentDir },
    generators: GENERATORS,
    pathLayouts: pathLayouts(contentDir || DEFAULT_CONTENT_DIR, new Date(), values.generator),
    photoExample: photoExample(values, defaults),
    yamlOnly: !offersToml(values.generator),
    dateKeys: DATE_KEYS,
    tagsKeys: TAGS_KEYS,
    descriptionKeys: DESCRIPTION_KEYS,
    drafts,
    publicDrafts,
    // Found at setup (util/siteDetection.js hexoDeploys); shown while Hexo is picked
    hexoDeploys: values.generator === "hexo" && req.publishing.hexoDeploys === true,
    defaultImageDir: defaults.imageDir,
    defaultImageUrl: defaults.imageUrl,
    mastodonConnection: req.mastodonConnection,
    // Connected before photos were shared: posts stay text-only until a reconnect
    mastodonWithoutPhotos: Boolean(
      req.mastodonConnection && !hasMedia(req.mastodonConnection.scopes),
    ),
    mastodonError: Object.hasOwn(MASTODON_ERRORS, outcome) ? MASTODON_ERRORS[outcome] : undefined,
    mastodonNotice: Object.hasOwn(MASTODON_NOTICES, outcome)
      ? MASTODON_NOTICES[outcome]
      : undefined,
    openrouter: req.openrouter,
    blogDescriptionMax: BLOG_DESCRIPTION_MAX,
    openrouterError: pick(OPENROUTER_ERRORS, openrouterOutcome),
    openrouterNotice: pick(OPENROUTER_NOTICES, openrouterOutcome),
    bluesky: req.bluesky,
    blueskyHint: req.blueskyHint,
    blueskyError: pick(BLUESKY_ERRORS, req.query.bluesky),
    blueskyNotice: pick(BLUESKY_NOTICES, req.query.bluesky),
    requiredKeys: req.publishing.requiredKeys,
    keyTypeNames: TYPE_NAMES,
    keysCleared: "keysCleared" in req.query,
    // Running it for yourself: PUBLIC_URL changed after the GitHub App was created
    callbackMismatch: callbackMismatch(config, origin(req)),
    ...extra,
  });
}

// A NULL folder isn't shown as saved: the choice suggests Hugo's content root. NULL photo
// settings are shown empty, with the defaults as placeholders. Extra front matter is shown in
// the form it is typed in.
function savedValues(req) {
  const publishing = publishingSettings(req.publishing, config);
  return {
    ...publishing,
    contentDir: undefined,
    imageDir: req.publishing.imageDir || "",
    imageUrl: req.publishing.imageUrl || "",
    extraFrontMatterText: formatFrontMatterFields(publishing.extraFrontMatter),
  };
}

router.get("/settings", limiters.pages, isAuthenticated, hasSettings, async (req, res, next) => {
  try {
    const values = savedValues(req);
    const changed = typeof req.query.changed === "string" ? req.query.changed.split(",") : [];
    await renderSettings(req, res, values, {
      saved: "saved" in req.query,
      switched: switchNotice(values.generator, changed),
    });
  } catch (err) {
    next(err);
  }
});

// Invalid input re-renders what was typed, with the errors, and saves nothing. A new generator
// fills in its defaults (util/publishing.js switchGenerator), and the notice names them.
router.post("/settings", limiters.pages, isAuthenticated, hasSettings, async (req, res, next) => {
  try {
    const from = publishingSettings(req.publishing, config).generator;
    const { values, errors, changed } = parseSettingsForm(req.body, from);
    if (errors.length) return await renderSettings(req, res.status(400), values, { errors });
    await req.app.locals.settings.savePublishing(req.user.id, values);
    res.redirect(
      changed.length ? `/settings?saved&changed=${changed.join(",")}` : "/settings?saved",
    );
  } catch (err) {
    next(err);
  }
});

// "Check against my posts": compares the saved settings with the front matter keys of up to 5
// existing posts on the publishing branch (util/postCheck.js). Nothing read is kept or logged,
// and a GitHub failure shows a short message, never the response.
router.post(
  "/settings/check-posts",
  limiters.pages,
  isAuthenticated,
  limiters.publish,
  hasSettings,
  async (req, res, next) => {
    try {
      const publishing = publishingSettings(req.publishing, config);
      const { installationId, repoId, repoFullName } = req.publishing;
      let postCheck;
      if (!repoId) {
        postCheck = { error: "Reconnect your repository to check your posts." };
      } else {
        try {
          const reader = await req.app.locals.githubApp.repoReader(
            { installationId, repoId, repoFullName, branch: publishing.branch },
            { signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
          );
          postCheck = await checkPosts(reader, publishing);
        } catch (err) {
          console.error(`Post check failed: ${err.status || "no response"}`);
          postCheck = { error: "Couldn't read your posts from GitHub. Try again in a moment." };
        }
      }
      // A check that ran replaces the saved required keys, which publishing then checks notes
      // against; one that failed keeps them
      if (!postCheck.error) {
        req.publishing.requiredKeys = requiredKeys(postCheck);
        await req.app.locals.settings.saveRequiredKeys(req.user.id, req.publishing.requiredKeys);
        // An Astro schema's image key, such as heroImage, follows the schema as it is now
        if (publishing.generator === "astro") {
          req.publishing.imageKey = postCheck.imageKey || null;
          await req.app.locals.settings.saveImageKey(req.user.id, req.publishing.imageKey);
        }
      }
      await renderSettings(req, res, savedValues(req), { postCheck });
    } catch (err) {
      next(err);
    }
  },
);

// "My site doesn't need these": publishing stops checking notes for the saved required keys
router.post(
  "/settings/required-keys/clear",
  limiters.pages,
  isAuthenticated,
  async (req, res, next) => {
    try {
      await req.app.locals.settings.saveRequiredKeys(req.user.id, null);
      res.redirect("/settings?keysCleared#post-check-title");
    } catch (err) {
      next(err);
    }
  },
);

module.exports = router;
module.exports.commitAuthor = commitAuthor;
