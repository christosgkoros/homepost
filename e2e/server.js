// Test-only: the real app.js for the browser tests (playwright.config.js starts it), with every
// outside service faked and a sign-in route. Nothing in bin/www or app.js requires this file.
const express = require("express");
const session = require("express-session");

// None of the developer's .env reaches the app: every setting is cleared, then set here
const config = require("../config");
for (const key of Object.keys(config)) {
  if (typeof config[key] !== "object") config[key] = "";
}
config.github_allowed_logins = [];
config.production = false;
config.github_app_id = "e2e-app"; //an App is configured, so no page redirects to /setup/local
config.express_session_secret = "e2e-secret";
config.database_url = "postgres://e2e:e2e@127.0.0.1:1/unused"; //never connected: query is stubbed
config.hugo_host = "https://blog.example";

const USER = {
  id: "1",
  github_user_id: "42",
  github_login: "mona",
  name: "Mona",
  avatar_url: null,
};

// Postgres answers only passport's users lookup; everything else goes through the fakes below
const { getPool } = require("../db/pool");
getPool(config.database_url).query = async (sql) => {
  if (sql.includes("FROM users")) return { rows: [USER] };
  throw new Error(`e2e: unexpected query: ${sql.trim().split("\n")[0]}`);
};

// No request leaves the machine
globalThis.fetch = async (url) => {
  throw new Error(`e2e: blocked request to ${String(url instanceof Request ? url.url : url)}`);
};

// GitHub: nothing is committed
const github = require("../util/github");
github.commitFiles = async () => ({});

// Mastodon and Bluesky: connected, and every post succeeds
const social = require("../util/social");
const fakeTarget = (network, url) => ({ network, post: async () => ({ url }) });
social.userTargets = async () => [fakeTarget("Mastodon", "https://mastodon.example/@mona/1")];
social.blueskyTargets = async () => [fakeTarget("Bluesky", "https://bsky.app/profile/mona/post/1")];

// OpenRouter: connected, with one model; suggestions fill the empty fields
const ai = require("../util/ai");
ai.populateWithAI = async (data) => ({
  ...data,
  title: data.title || "A suggested title",
  tags: data.tags || "suggested",
});

const app = require("../app");

const publishing = {
  installationId: "7",
  repoId: "8",
  repoFullName: "mona/blog",
  contentDir: "content/notes",
  pathTemplate: null,
  frontMatter: null,
  urlTemplate: null,
  branch: null,
  draft: false,
  aiModel: null,
  blogDescription: null,
  repoLastUsedAt: null,
  generator: "hugo",
  imageDir: null,
  imageUrl: null,
  extraFrontMatter: null,
  siteSkipsDrafts: false,
  dateKey: null,
  tagsKey: null,
  descriptionKey: null,
  hexoDeploys: false,
  requiredKeys: null,
};
const noop = async () => {};

app.locals.settings = {
  get: async () => ({ ...publishing }),
  savePublishing: async (userId, values) => void Object.assign(publishing, values),
  saveAi: async (userId, values) => void Object.assign(publishing, values),
  hasOpenRouterKey: async () => true,
  getOpenRouterKey: async () => "sk-or-e2e",
  markRepoUsed: noop,
  markOpenRouterUsed: noop,
  // Not kept, so a check on /settings never stops another test's publish
  saveRequiredKeys: noop,
};
// Two existing posts for "Check against my posts" on /settings
const posts = {
  "content/notes/2024-05-02-new.md": "+++\ntitle = 'New'\ndate = 2024-05-02\nslug = 'new'\n+++\n",
  "content/notes/2024-05-01-old.md": "+++\ntitle = 'Old'\ndate = 2024-05-01\nslug = 'old'\n+++\n",
};
app.locals.githubApp = {
  repoToken: async () => "e2e-token",
  // A public repo, so the composer and /settings warn that drafts can be read on GitHub. The demo
  // video (scripts/demo-record.mjs) sets E2E_PRIVATE_REPO=1 to leave that fine print out.
  repoIsPublic: async () => process.env.E2E_PRIVATE_REPO !== "1",
  repoReader: async () => ({
    listMarkdown: async () => Object.keys(posts),
    readFile: async (path) => posts[path] ?? null,
  }),
};
app.locals.openrouterClient = {
  keyInfo: async () => ({ label: "e2e", usage: 0, limit: null }),
  listModels: async () => [{ id: "openai/gpt-4o-mini", name: "GPT-4o mini" }],
};
app.locals.mastodonStore = {
  getConnection: async () => ({
    instance: "https://mastodon.example",
    scopes: "write:statuses write:media profile",
    handle: "@mona@mastodon.example",
  }),
  markUsed: noop,
};
app.locals.blueskyStore = {
  getConnection: async () => ({ did: "did:plc:e2e", handle: "mona.bsky.social" }),
};
app.locals.blueskyClientFor = () => {
  throw new Error("e2e: no Bluesky client");
};

// Sessions in memory. app.js's own session middleware sees req.session and leaves it be.
const outer = express();
outer.use(session({ secret: "e2e-secret", resave: false, saveUninitialized: false }));
outer.get("/__e2e/sign-in", (req, res) => {
  req.session.passport = { user: USER.id };
  const next = typeof req.query.next === "string" && /^\/(?!\/)/.test(req.query.next);
  res.redirect(next ? req.query.next : "/");
});
outer.use(app);

const port = Number(process.env.PORT) || 3100;
outer.listen(port, "127.0.0.1", () => console.log(`e2e server on http://127.0.0.1:${port}`));
