import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");

// The real app.js with Postgres stubbed (as in routes/csrf.test.js), signed in through a
// shared session so every request carries the same CSRF token
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected: query is stubbed
//Bluesky off: with a key, /settings would query bluesky_connections, which isn't stubbed here
config.bluesky_oauth_private_key = "";
const { getPool } = require("../db/pool");
const app = require("../app");

const USER = { id: "1", github_user_id: "42", github_login: "mona", name: "Mona" };
let settingsRow;
let updates;
// What saveRequiredKeys stored, parsed: null clears them
let keySaves;
// What saveImageKey stored (Astro only)
let imageKeySaves;
// The Mastodon connection /settings shows, or null for none
let mastodonRow;
const realGitHubApp = app.locals.githubApp;

beforeEach(() => {
  //the settings page only asks whether the repo is public (for the drafts warning)
  app.locals.githubApp = { repoIsPublic: async () => false };
  settingsRow = {
    installation_id: "7",
    repo_id: "8",
    repo_full_name: "mona/blog",
    content_dir: null,
    front_matter: null,
    url_template: null,
    branch: null,
    draft: false,
  };
  updates = [];
  keySaves = [];
  imageKeySaves = [];
  mastodonRow = null;
  vi.spyOn(getPool(config.database_url), "query").mockImplementation(async (sql, params) => {
    if (sql.includes("FROM users")) return { rows: [USER] };
    if (sql.includes("FROM settings")) return { rows: settingsRow ? [settingsRow] : [] };
    if (sql.includes("FROM mastodon_connections")) {
      return { rows: mastodonRow ? [mastodonRow] : [] };
    }
    if (sql.includes("FROM secrets")) return { rows: [] }; //no OpenRouter key
    if (sql.includes("UPDATE settings SET repo_last_used_at")) return { rows: [] };
    if (sql.includes("UPDATE settings SET content_dir")) {
      updates.push(params);
      return { rows: [] };
    }
    if (sql.includes("UPDATE settings SET required_keys")) {
      keySaves.push(params[1] === null ? null : JSON.parse(params[1]));
      return { rows: [] };
    }
    if (sql.includes("UPDATE settings SET image_key")) {
      imageKeySaves.push(params[1]);
      return { rows: [] };
    }
    if (sql.includes("FROM bluesky_connections")) return { rows: [] }; //keyless loopback client
    throw new Error(`Unexpected query in test: ${sql}`);
  });
});

afterEach(() => {
  app.locals.githubApp = realGitHubApp;
  vi.restoreAllMocks();
});

function signedIn() {
  const session = { passport: { user: USER.id }, save: (done) => done() };
  const outer = express();
  outer.use((req, res, next) => {
    req.session = session;
    next();
  });
  outer.use(app);
  return outer;
}

async function tokenFrom(agent) {
  const page = await request(agent).get("/settings");
  expect(page.status).toBe(200);
  return page.text.match(/name="_csrf" value="([\w-]+)"/)[1];
}

const VALID = {
  generator: "hugo",
  content_dir: "content/posts/",
  path_preset: "{slug}/index.md",
  path_template: "",
  front_matter: "yaml",
  url_template: "https://blog.example/{yyyy}/{mm}/{dd}/{slug}/",
  branch: "live",
  draft: "on",
};

describe("the all repositories notice on /settings", () => {
  const NOTICE = "Homepost only needs your blog's repository";

  it("suggests Only select repositories when the App has all of them", async () => {
    const getRepositorySelection = vi.fn(async () => "all");
    app.locals.githubApp = { repoIsPublic: async () => false, getRepositorySelection };
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(200);
    expect(res.text).toContain(NOTICE);
    expect(res.text).toContain('href="https://github.com/settings/installations/7"');
    expect(getRepositorySelection).toHaveBeenCalledWith("7", { signal: expect.any(AbortSignal) });
  });

  it("shows nothing for selected repositories", async () => {
    app.locals.githubApp = {
      repoIsPublic: async () => false,
      getRepositorySelection: async () => "selected",
    };
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(NOTICE);
  });

  it("shows nothing when GitHub can't be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    app.locals.githubApp = {
      repoIsPublic: async () => false,
      getRepositorySelection: async () => Promise.reject(new Error("down")),
    };
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Settings");
    expect(res.text).not.toContain(NOTICE);
  });
});

describe("the public drafts warning on /settings", () => {
  const WARNING = "Your repository is public, so anyone can read drafts on GitHub";

  it("warns next to the drafts default when the repo is public", async () => {
    const repoIsPublic = vi.fn(async () => true);
    app.locals.githubApp = { repoIsPublic };
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(200);
    expect(res.text).toContain(WARNING);
    expect(res.text.indexOf(WARNING)).toBeGreaterThan(
      res.text.indexOf("Save new content as drafts by default"),
    );
    expect(repoIsPublic).toHaveBeenCalledWith(
      { installationId: "7", repoId: "8", repoFullName: "mona/blog" },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("shows nothing when the repo is private", async () => {
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain("Save new content as drafts by default");
    expect(res.text).not.toContain(WARNING);
  });

  it("shows nothing and still saves when the visibility can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    app.locals.githubApp = { repoIsPublic: async () => Promise.reject(new Error("down")) };
    const page = await request(signedIn()).get("/settings");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Save new content as drafts by default");
    expect(page.text).not.toContain(WARNING);
    const res = await save(VALID);
    expect(res.status).toBe(302);
    expect(updates).toHaveLength(1);
  });

  it("doesn't ask while the repo is disconnected", async () => {
    settingsRow = { ...settingsRow, repo_id: null };
    const repoIsPublic = vi.fn(async () => true);
    app.locals.githubApp = { repoIsPublic };
    const res = await request(signedIn()).get("/settings");
    expect(res.text).not.toContain(WARNING);
    expect(repoIsPublic).not.toHaveBeenCalled();
  });
});

async function save(fields) {
  const agent = signedIn();
  const _csrf = await tokenFrom(agent);
  return request(agent)
    .post("/settings")
    .type("form")
    .send({ _csrf, ...fields });
}

describe("/settings GitHub App callback notice", () => {
  const saved = {};
  const NAMES = ["public_url", "github_app_slug", "github_app_callback_url"];
  beforeEach(() => {
    for (const name of NAMES) saved[name] = config[name];
    config.github_app_slug = "homepost-laptop";
    config.github_app_callback_url = "http://127.0.0.1:3000/auth/github/callback";
  });
  afterEach(() => {
    for (const name of NAMES) config[name] = saved[name];
  });

  it("says the App's callback URL has to be updated when PUBLIC_URL doesn't match it", async () => {
    config.public_url = "https://laptop.tail1234.ts.net";
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(200);
    expect(res.text).toContain('id="github-callback"');
    expect(res.text).toContain("<code>http://127.0.0.1:3000/auth/github/callback</code>");
    expect(res.text).toContain("<code>https://laptop.tail1234.ts.net/auth/github/callback</code>");
    expect(res.text).toContain('href="https://github.com/settings/apps/homepost-laptop"');
  });

  it("shows nothing while they match", async () => {
    config.public_url = "https://laptop.tail1234.ts.net";
    config.github_app_callback_url = "https://laptop.tail1234.ts.net/auth/github/callback";
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('id="github-callback"');
  });

  it("shows nothing for an App whose callback URL isn't known", async () => {
    config.public_url = "https://laptop.tail1234.ts.net";
    config.github_app_callback_url = "";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).not.toContain('id="github-callback"');
  });

  it("is on the sign-in page too, where signing in fails until it is fixed", async () => {
    config.public_url = "https://laptop.tail1234.ts.net";
    const res = await request(app).get("/login");
    expect(res.status).toBe(200);
    expect(res.text).toContain('id="github-callback"');
  });
});

describe("/settings", () => {
  it("sends signed-out visitors to sign in", async () => {
    const res = await request(app).get("/settings");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });

  it("sends a user without settings to /setup", async () => {
    settingsRow = null;
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/setup");
  });

  it("shows the current settings with defaults, the CSRF token and the top bar link", async () => {
    const host = config.hugo_host;
    config.hugo_host = "https://blog.example";
    const res = await request(signedIn()).get("/settings");
    config.hugo_host = host;
    expect(res.status).toBe(200);
    expect(res.text).toContain("<title>Settings · Homepost</title>");
    expect(res.text).toMatch(/name="content_dir" value="content"/);
    expect(res.text).toContain('value="https://blog.example/notes/{yyyy}/{mm}/{dd}/{slug}/"');
    // Each file layout choice reads "<label>: <code>…</code>", with a space
    expect(res.text).toMatch(/\w: <code>\{/);
    expect(res.text).not.toMatch(/:<code>/);
    expect(res.text).toMatch(/value="toml" checked/);
    expect(res.text).toContain("Save new content as drafts by default");
    expect(res.text).toMatch(/<input type="hidden" name="_csrf" value="[\w-]{43}">/);
    expect(res.text).toContain('<a class="link-button" href="/settings">Settings</a>');
  });

  it("saves valid settings and says so", async () => {
    const res = await save(VALID);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?saved");
    expect(updates).toEqual([
      [
        "1",
        "content/posts",
        "yaml",
        "https://blog.example/{yyyy}/{mm}/{dd}/{slug}/",
        "live",
        true,
        "{slug}/index.md",
        "hugo",
        null,
        null,
        null,
        false,
        "date",
        "tags",
        null,
      ],
    ]);

    const page = await request(signedIn()).get("/settings?saved");
    expect(page.text).toContain("Settings saved.");
  });

  it("saves an empty branch as the default branch and an empty template as no links", async () => {
    const res = await save({ ...VALID, url_template: "", branch: "", draft: undefined });
    expect(res.status).toBe(302);
    expect(updates).toEqual([
      [
        "1",
        "content/posts",
        "yaml",
        "",
        null,
        false,
        "{slug}/index.md",
        "hugo",
        null,
        null,
        null,
        false,
        "date",
        "tags",
        null,
      ],
    ]);
  });

  it("shows the date and tags keys as selects, the saved ones chosen, and saves them", async () => {
    let res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('<select id="date_key" name="date_key">');
    expect(res.text).toContain('<option value="date" selected>date</option>');
    expect(res.text).toContain('<option value="tags" selected>tags</option>');
    expect(res.text).toContain('<option value="none">none (no tags)</option>');
    settingsRow.date_key = "pubDate";
    settingsRow.tags_key = "none";
    res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('<option value="pubDate" selected>pubDate</option>');
    expect(res.text).toContain('<option value="none" selected>none (no tags)</option>');

    res = await save({ ...VALID, date_key: "pubDatetime", tags_key: "categories" });
    expect(res.status).toBe(302);
    expect(updates[0].slice(12)).toEqual(["pubDatetime", "categories", null]);
  });

  it("offers the description key, none by default, and saves it", async () => {
    let res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('<select id="description_key" name="description_key">');
    expect(res.text).toContain('<option value="none" selected>none</option>');
    expect(res.text).toContain('<option value="summary">summary</option>');
    expect(res.text).toContain("Taken from the first sentence of each post");
    settingsRow.description_key = "excerpt";
    res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('<option value="excerpt" selected>excerpt</option>');
    expect(res.text).toContain('<option value="none">none</option>');

    res = await save({ ...VALID, description_key: "description" });
    expect(res.status).toBe(302);
    res = await save({ ...VALID, description_key: "none" });
    expect(res.status).toBe(302);
    expect(updates.map((params) => params[14])).toEqual(["description", null]);
  });

  it("refuses an unknown description key and extra front matter that repeats it", async () => {
    let res = await save({ ...VALID, description_key: "blurb" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Choose a description key");
    res = await save({ ...VALID, description_key: "summary", extra_front_matter: "summary: x" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Homepost writes summary itself");
    expect(res.text).toContain('<option value="summary" selected>summary</option>');
    expect(updates).toEqual([]);
  });

  it("refuses an unknown key name and extra front matter that repeats the chosen one", async () => {
    let res = await save({ ...VALID, date_key: "created" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Choose a date key");
    res = await save({ ...VALID, tags_key: "keywords", extra_front_matter: "keywords: [a]" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Homepost writes keywords itself");
    // The re-rendered form keeps the choice
    expect(res.text).toContain('<option value="keywords" selected>keywords</option>');
    expect(updates).toEqual([]);
  });

  it("shows empty photo fields with the defaults and where today's photo would go", async () => {
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain("Photo folder");
    expect(res.text).toContain("Photo URL prefix");
    expect(res.text).toMatch(/name="image_dir" value="" [^>]*placeholder="static\/images"/);
    expect(res.text).toMatch(/name="image_url" value="" [^>]*placeholder="\/images"/);
    expect(res.text).toMatch(
      /<code>static\/images\/\d{4}\/\d{2}\/\d{2}\/my-post-1\.jpg<\/code> and be linked as\s*<code>\/images\/\d{4}\/\d{2}\/\d{2}\/my-post-1\.jpg<\/code>/,
    );
  });

  it("shows the saved photo folder and prefix in the example", async () => {
    settingsRow.image_dir = "assets/images";
    settingsRow.image_url = "/myrepo/assets/images";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('name="image_dir" value="assets/images"');
    expect(res.text).toContain('name="image_url" value="/myrepo/assets/images"');
    expect(res.text).toMatch(/<code>assets\/images\/\d{4}\/\d{2}\/\d{2}\/my-post-1\.jpg<\/code>/);
    expect(res.text).toMatch(/<code>\/myrepo\/assets\/images\/\d{4}\/\d{2}\/\d{2}\/my-post-1\.jpg/);
  });

  it("saves a photo folder and URL prefix", async () => {
    const res = await save({ ...VALID, image_dir: "assets/images/", image_url: "/assets/images" });
    expect(res.status).toBe(302);
    expect(updates[0].slice(8, 10)).toEqual(["assets/images", "/assets/images"]);
  });

  it("saves extra front matter as JSON in order and shows it back as typed", async () => {
    const res = await save({
      ...VALID,
      extra_front_matter: "layout: post\r\n\r\ncategories: [notes, 'diy']\ncomments: false\n",
    });
    expect(res.status).toBe(302);
    const stored = updates[0][10];
    expect(JSON.parse(stored)).toEqual([
      { key: "layout", value: "post" },
      { key: "categories", value: ["notes", "diy"] },
      { key: "comments", value: false },
    ]);

    settingsRow.extra_front_matter = JSON.parse(stored); //pg parses jsonb
    const page = await request(signedIn()).get("/settings");
    expect(page.text).toContain("Extra front matter");
    expect(page.text).toMatch(
      /<textarea[^>]*name="extra_front_matter"[^>]*>layout: post\ncategories: \[notes, diy\]\ncomments: false<\/textarea>/,
    );
  });

  it("commits the saved extra front matter in the next note", async () => {
    await save({ ...VALID, extra_front_matter: 'layout: post\ncategories: [notes]\nx: "a\\"b"' });
    settingsRow = {
      ...settingsRow,
      content_dir: "_posts",
      front_matter: "yaml",
      generator: "jekyll",
      extra_front_matter: JSON.parse(updates[0][10]),
    };
    const github = require("../util/github");
    const commit = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    app.locals.githubApp = { repoToken: async () => "ghs_token" };
    const agent = signedIn();
    const _csrf = await tokenFrom(agent);
    const res = await request(agent)
      .post("/")
      .type("form")
      .send({ _csrf, action: "publish", title: "Hi", note: "Hello." });
    expect(res.text).toContain("<h1>Published</h1>");
    const [{ content }] = commit.mock.calls[0][0];
    expect(content).toMatch(
      /^---\ntitle: "Hi"\ndate: "[^"]+"\ntags: \[\]\nlayout: "post"\ncategories: \["notes"\]\nx: "a\\\\\\"b"\n---\nHello\.\n$/,
    );
  });

  it("shows an empty extra front matter field for NULL", async () => {
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/<textarea[^>]*name="extra_front_matter"[^>]*><\/textarea>/);
  });

  it("rejects invalid extra front matter, keeping what was typed, and saves nothing", async () => {
    const res = await save({ ...VALID, extra_front_matter: "title: Mine\nlayout: <post>" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Homepost writes title itself");
    expect(res.text).toContain("title: Mine\nlayout: &lt;post&gt;</textarea>");
    expect(updates).toEqual([]);
  });

  it("rejects an invalid photo folder or prefix, keeping what was typed, and saves nothing", async () => {
    const res = await save({ ...VALID, image_dir: "/abs", image_url: "images" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("The photo folder must be relative (no leading /).");
    expect(res.text).toContain(
      "The photo URL prefix must start with /, such as /images or /assets/images.",
    );
    expect(res.text).toContain('name="image_dir" value="/abs"');
    expect(res.text).not.toContain("Today&#39;s photo would go to");
    expect(res.text).not.toContain("Today's photo would go to");
    expect(updates).toEqual([]);
  });

  it("offers the site choice first, with Hugo checked for a NULL generator", async () => {
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/name="generator" value="hugo" checked/);
    expect(res.text).toMatch(/name="generator" value="jekyll">/);
    expect(res.text).toMatch(/name="generator" value="other">/);
    expect(res.text).toContain("Other Markdown site");
    expect(res.text.indexOf('name="generator"')).toBeLessThan(
      res.text.indexOf('name="content_dir"'),
    );
  });

  it("hides the draft box on an Other site", async () => {
    settingsRow.generator = "other";
    settingsRow.draft = true;
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/name="generator" value="other" checked/);
    expect(res.text).not.toContain('name="draft"');
    expect(res.text).not.toContain("Save new content as drafts by default");
  });

  it("shows the draft box on a Jekyll site, ticked from the setting", async () => {
    settingsRow.generator = "jekyll";
    settingsRow.draft = true;
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/name="generator" value="jekyll" checked/);
    expect(res.text).toMatch(/<input[^>]*name="draft"[^>]* checked/);
    expect(res.text).toContain("Save new content as drafts by default");
  });

  it("saves Jekyll with its draft default", async () => {
    const res = await save({ ...VALID, generator: "jekyll", path_preset: "{slug}.md" });
    expect(res.status).toBe(302);
    expect(updates[0][5]).toBe(true);
    expect(updates[0][7]).toBe("jekyll");
  });

  // The form as GET /settings fills it for a fresh Hugo user
  const FRESH = {
    generator: "hugo",
    content_dir: "content",
    path_preset: "{yyyy}/{mm}/{dd}/{slug}.md",
    front_matter: "toml",
    image_dir: "",
    image_url: "",
    extra_front_matter: "",
  };
  // savePublishing's parameters: content_dir, front_matter, path_template, generator, image_dir,
  // image_url, extra_front_matter
  const saved = (params) => [
    params[1],
    params[2],
    params[6],
    params[7],
    params[8],
    params[9],
    params[10],
  ];

  it("fills in Jekyll's defaults when Jekyll is picked from fresh Hugo defaults, and says so", async () => {
    const res = await save({ ...FRESH, generator: "jekyll" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(
      "/settings?saved&changed=contentDir,pathTemplate,frontMatter,imageDir,imageUrl,extraFrontMatter",
    );
    expect(saved(updates[0])).toEqual([
      "_posts",
      "yaml",
      "{yyyy}-{mm}-{dd}-{slug}.md",
      "jekyll",
      "assets/images",
      "/assets/images",
      '[{"key":"layout","value":"post"}]',
    ]);
    settingsRow.generator = "jekyll";
    const page = await request(signedIn()).get(res.headers.location);
    expect(page.text).toContain(
      "Settings saved. Changed to Jekyll's defaults: content folder, file layout, front matter, photo folder, photo URL prefix, extra front matter.",
    );
  });

  it("keeps the fields changed from Hugo's defaults when switching to Jekyll", async () => {
    const res = await save({
      ...FRESH,
      generator: "jekyll",
      content_dir: "blog/_posts",
      image_url: "/img",
      extra_front_matter: "comments: true",
    });
    expect(res.headers.location).toBe("/settings?saved&changed=pathTemplate,frontMatter,imageDir");
    expect(saved(updates[0])).toEqual([
      "blog/_posts",
      "yaml",
      "{yyyy}-{mm}-{dd}-{slug}.md",
      "jekyll",
      "assets/images",
      "/img",
      '[{"key":"comments","value":true}]',
    ]);
  });

  it("goes back to Hugo's defaults when switching back from Jekyll's", async () => {
    settingsRow.generator = "jekyll";
    const res = await save({
      generator: "hugo",
      content_dir: "_posts",
      path_preset: "{yyyy}-{mm}-{dd}-{slug}.md",
      front_matter: "yaml",
      image_dir: "assets/images",
      image_url: "/assets/images",
      extra_front_matter: "layout: post",
    });
    expect(res.status).toBe(302);
    expect(saved(updates[0])).toEqual([
      "content",
      "toml",
      "{yyyy}/{mm}/{dd}/{slug}.md",
      "hugo",
      "static/images",
      "/images",
      null,
    ]);
  });

  it("says nothing more when the generator didn't change", async () => {
    const res = await save(FRESH);
    expect(res.headers.location).toBe("/settings?saved");
    const page = await request(signedIn()).get("/settings?saved");
    expect(page.text).toContain('<p class="muted" role="status">Settings saved.</p>');
    // Only known field names from the query string are named
    const crafted = await request(signedIn()).get("/settings?saved&changed=<b>,toString");
    expect(crafted.text).toContain('<p class="muted" role="status">Settings saved.</p>');
  });

  it("refuses Page bundle and TOML for Jekyll when they weren't Hugo's defaults", async () => {
    settingsRow.generator = "jekyll";
    const res = await save({ ...FRESH, generator: "jekyll", path_preset: "{slug}/index.md" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("choose a layout other than Page bundle");
    expect(res.text).toContain("Jekyll reads only YAML front matter");
    expect(updates).toEqual([]);
  });

  it("offers Jekyll only its layouts and YAML, with its defaults and the title advice", async () => {
    settingsRow.generator = "jekyll";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).not.toContain('value="{slug}/index.md"');
    expect(res.text).not.toContain('value="toml"');
    expect(res.text).toMatch(/value="yaml" checked/);
    expect(res.text).toMatch(/value="\{yyyy\}-\{mm\}-\{dd\}-\{slug\}\.md" checked/);
    expect(res.text).toContain("Date-prefixed (default):");
    expect(res.text).toContain('placeholder="assets/images"');
    expect(res.text).toContain("show an untitled post's file name as its title");
    expect(res.text).not.toContain("photos sit next to index.md");
  });

  it("offers Eleventy page bundles and only YAML, with the posts tag advice", async () => {
    settingsRow.generator = "eleventy";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('value="{slug}/index.md"');
    expect(res.text).not.toContain('value="toml"');
    expect(res.text).toMatch(/value="yaml" checked/);
    expect(res.text).toContain("Flat (default):");
    expect(res.text).toContain('placeholder="public/images"');
    expect(res.text).toContain("only if their folder adds your site's posts tag");
    expect(res.text).toContain("may need a directory data file");
    expect(res.text).not.toContain('name="draft"');
    expect(res.text).not.toContain("untitled post");
  });

  it("offers Hexo only its layouts and YAML, with drafts as published: false", async () => {
    settingsRow.generator = "hexo";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).not.toContain('value="{slug}/index.md"');
    expect(res.text).not.toContain('value="toml"');
    expect(res.text).toMatch(/value="yaml" checked/);
    expect(res.text).toMatch(/value="\{slug\}\.md" checked/);
    expect(res.text).toContain("Flat (default):");
    expect(res.text).toContain('placeholder="source/images"');
    expect(res.text).toContain('name="draft"');
    expect(res.text).not.toContain("photos sit next to index.md");
    expect(res.text).not.toContain("hexo deploy");
  });

  it("offers Zola every layout, TOML and YAML, and drafts, and says it needs _index.md", async () => {
    settingsRow.generator = "zola";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('value="{slug}/index.md"');
    expect(res.text).toMatch(/value="toml" checked/);
    expect(res.text).toContain('value="yaml"');
    expect(res.text).toContain("Flat (default):");
    expect(res.text).toContain('name="draft"');
    expect(res.text).toContain("the content folder needs an _index.md section file");
    settingsRow.generator = "hugo";
    expect((await request(signedIn()).get("/settings")).text).not.toContain("_index.md");
  });

  it("warns a Hexo site deployed with hexo deploy, and only while Hexo is picked", async () => {
    Object.assign(settingsRow, { generator: "hexo", hexo_deploys: true });
    const hexo = await request(signedIn()).get("/settings");
    expect(hexo.text).toContain(
      "Your _config.yml deploys this site from a computer with hexo deploy, so a commit alone won't update it.",
    );
    settingsRow.generator = "hugo";
    expect((await request(signedIn()).get("/settings")).text).not.toContain("hexo deploy");
  });

  it("refuses TOML and page bundles for Hexo and saves nothing", async () => {
    settingsRow.generator = "hexo";
    const res = await save({
      ...FRESH,
      generator: "hexo",
      front_matter: "toml",
      path_preset: "{slug}/index.md",
    });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Hexo reads YAML front matter, not TOML, so choose YAML.");
    expect(res.text).toContain("photos in a folder named after it, not in a page bundle");
  });

  it("asks only Eleventy whether the site leaves out drafts, with how to check", async () => {
    for (const generator of ["hugo", "jekyll", "other"]) {
      settingsRow.generator = generator;
      const res = await request(signedIn()).get("/settings");
      expect(res.text).not.toContain('name="site_skips_drafts"');
    }
    settingsRow.generator = "eleventy";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/<input type="checkbox" name="site_skips_drafts">/);
    expect(res.text).toContain("My site leaves out pages with");
    expect(res.text).toContain("<code>draft: true</code>");
    expect(res.text).toContain('To check, look for addPreprocessor("drafts" in your');
  });

  it("offers Eleventy drafts once its site is saved as leaving them out", async () => {
    settingsRow.generator = "eleventy";
    settingsRow.site_skips_drafts = true;
    settingsRow.draft = true;
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/<input type="checkbox" name="site_skips_drafts" checked>/);
    expect(res.text).toMatch(/<input[^>]*name="draft"[^>]* checked/);
    expect(res.text).toContain("Save new content as drafts by default");
  });

  const ELEVENTY = {
    generator: "eleventy",
    content_dir: "content/blog",
    path_preset: "{slug}.md",
    front_matter: "yaml",
    draft: "on",
  };

  it("saves the Eleventy drafts box with the draft default, and neither without it", async () => {
    settingsRow.generator = "eleventy";
    await save({ ...ELEVENTY, site_skips_drafts: "on" });
    await save(ELEVENTY);
    expect(updates.map((params) => [params[5], params[11]])).toEqual([
      [true, true],
      [false, false],
    ]);
  });

  // Publishes a note from the composer with the draft box ticked; returns the committed file
  async function publishDraft() {
    const github = require("../util/github");
    const commit = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    app.locals.githubApp = { repoToken: async () => "ghs_token" };
    const agent = signedIn();
    const page = await request(agent).get("/");
    const _csrf = page.text.match(/name="_csrf" value="([\w-]+)"/)[1];
    const res = await request(agent).post("/").type("form").send({
      _csrf,
      action: "publish",
      title: "Hi",
      note: "Hello.",
      draftChoice: "1",
      draft: "on",
    });
    return { page, res, content: commit.mock.calls[0][0][0].content };
  }

  it("writes a Hexo draft as published: false, as the composer says", async () => {
    Object.assign(settingsRow, { generator: "hexo", content_dir: "source/_posts" });
    const { page, res, content } = await publishDraft();
    expect(page.text).toContain("published: false");
    expect(res.text).toContain("<h1>Saved as a draft</h1>");
    expect(content).toMatch(/^---\ntitle: "Hi"\n/);
    expect(content).toContain("published: false\n");
    expect(content).not.toContain("draft");
  });

  it("offers the composer's draft box on Eleventy only when the site leaves out drafts", async () => {
    Object.assign(settingsRow, { generator: "eleventy", content_dir: "content/blog" });
    settingsRow.site_skips_drafts = true;
    const { page, res, content } = await publishDraft();
    expect(page.text).toContain('name="draft"');
    expect(page.text).toContain("Drafts get draft: true");
    expect(res.text).toContain("<h1>Saved as a draft</h1>");
    expect(content).toContain("\ndraft: true\n");
  });

  it("publishes a draft posted to an Eleventy site that may publish drafts", async () => {
    Object.assign(settingsRow, { generator: "eleventy", content_dir: "content/blog" });
    settingsRow.draft = true;
    const { page, res, content } = await publishDraft();
    expect(page.text).not.toContain('name="draft"');
    expect(res.text).toContain("<h1>Published</h1>");
    expect(content).not.toContain("draft");
  });

  it("refuses TOML for Eleventy and saves nothing", async () => {
    settingsRow.generator = "eleventy";
    const res = await save({ ...FRESH, generator: "eleventy", front_matter: "toml" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Eleventy reads YAML front matter by default, so choose YAML.");
    expect(updates).toEqual([]);
  });

  it("offers Hugo every layout and both formats, without the Jekyll title advice", async () => {
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('value="{slug}/index.md"');
    expect(res.text).toContain('value="toml"');
    expect(res.text).toContain("By date (default):");
    expect(res.text).toContain("Where your content goes in your site");
    expect(res.text).not.toContain("untitled post");
  });

  it("saves Other, and never a draft default with it", async () => {
    const res = await save({ ...VALID, generator: "other" });
    expect(res.status).toBe(302);
    expect(updates[0][5]).toBe(false);
    expect(updates[0][7]).toBe("other");
  });

  it("rejects an unknown site generator and saves nothing", async () => {
    const res = await save({ ...VALID, generator: "gatsby" });
    expect(res.status).toBe(400);
    expect(res.text).toContain(
      "Choose Hugo, Jekyll, Eleventy, Hexo, Zola, Astro or Other Markdown site.",
    );
    expect(updates).toEqual([]);
  });

  it("offers the file layouts with example paths, the default checked for a NULL layout", async () => {
    const res = await request(signedIn()).get("/settings");
    const [yyyy, mm, dd] = [
      new Date().getFullYear(),
      new Date().getMonth() + 1,
      new Date().getDate(),
    ]
      .map(String)
      .map((v) => v.padStart(2, "0"));
    expect(res.text).toMatch(/value="\{yyyy\}\/\{mm\}\/\{dd\}\/\{slug\}\.md" checked/);
    for (const preset of ["{slug}.md", "{slug}/index.md", "{yyyy}-{mm}-{dd}-{slug}.md"]) {
      expect(res.text).toContain(`name="path_preset" value="${preset}"`);
    }
    expect(res.text).toContain(`content/${yyyy}/${mm}/${dd}/my-post.md`);
    expect(res.text).toContain("content/my-post.md");
    expect(res.text).toContain("content/my-post/index.md");
    expect(res.text).toContain(`content/${yyyy}-${mm}-${dd}-my-post.md`);
    expect(res.text).toMatch(/value="custom">/);
  });

  it("shows a saved custom layout in the custom field", async () => {
    settingsRow.path_template = "{yyyy}/{slug}.md";
    settingsRow.content_dir = "posts";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/value="custom" checked/);
    expect(res.text).toContain('name="path_template" value="{yyyy}/{slug}.md"');
    expect(res.text).toContain("posts/my-post/index.md");
  });

  it("saves a custom layout", async () => {
    const res = await save({ ...VALID, path_preset: "custom", path_template: "{yyyy}/{slug}.md" });
    expect(res.status).toBe(302);
    expect(updates[0][6]).toBe("{yyyy}/{slug}.md");
  });

  it("lets a user whose repo was removed still edit settings", async () => {
    settingsRow.repo_id = null;
    expect((await request(signedIn()).get("/settings")).status).toBe(200);
  });

  it.each([
    ["content_dir", "/content/notes", "must be relative"],
    ["content_dir", "content/../notes", "contain . or .. segments"],
    ["content_dir", "./notes", "contain . or .. segments"],
    ["content_dir", "content//notes", "separated by single slashes"],
    ["content_dir", "", "Enter a content folder"],
    ["path_preset", "{title}.md", "Choose a file layout"],
    ["front_matter", "json", "Choose TOML or YAML"],
    ["url_template", "http://blog.example/{slug}/", "must be an https URL"],
    ["url_template", "https://blog.example/{year}/{slug}/", "Unknown placeholder {year}"],
    ["url_template", "blog.example/{slug}", "must be a full URL"],
    ["branch", "feature..x", "valid branch name"],
    ["branch", "-x", "valid branch name"],
    ["branch", "has space", "valid branch name"],
    ["branch", "main.lock", "valid branch name"],
  ])("rejects %s %j, re-rendering the form and saving nothing", async (name, value, message) => {
    const res = await save({ ...VALID, [name]: value });
    expect(res.status).toBe(400);
    expect(res.text).toContain('role="alert"');
    expect(res.text).toContain(message);
    expect(res.text).toContain('action="/settings"');
    expect(updates).toEqual([]);
  });

  describe("content folder", () => {
    it("is a text field with the saved folder, and lists nothing from the repo", async () => {
      settingsRow.content_dir = "content/posts";
      const res = await request(signedIn()).get("/settings");
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/type="text" name="content_dir" value="content\/posts"/);
      expect(res.text).not.toContain('type="radio" name="content_dir"');
    });

    it("defaults to content, Hugo's content root, for a NULL folder", async () => {
      const res = await request(signedIn()).get("/settings");
      expect(res.text).toMatch(/name="content_dir" value="content"/);
    });

    it("saves the typed folder without trailing slashes", async () => {
      await save({ ...VALID, content_dir: "content/new/" });
      expect(updates.map((params) => params[1])).toEqual(["content/new"]);
    });

    it("re-renders an invalid folder in the field", async () => {
      const res = await save({ ...VALID, content_dir: "a/../b" });
      expect(res.status).toBe(400);
      expect(res.text).toMatch(/name="content_dir" value="a\/..\/b"/);
      expect(updates).toEqual([]);
    });
  });

  it("rejects an invalid custom layout and keeps it in the field", async () => {
    const res = await save({ ...VALID, path_preset: "custom", path_template: "../{slug}.md" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("contain . or .. segments");
    expect(res.text).toMatch(/value="custom" checked/);
    expect(res.text).toContain('name="path_template" value="../{slug}.md"');
    expect(updates).toEqual([]);
  });

  it("refuses a POST without the CSRF token and saves nothing", async () => {
    const agent = signedIn();
    await tokenFrom(agent);
    const res = await request(agent).post("/settings").type("form").send(VALID);
    expect(res.status).toBe(403);
    expect(res.text).toContain("Reload the page");
    expect(updates).toEqual([]);
  });
});

describe("Check against my posts", () => {
  const POSTS = {
    "src/content/blog/2024-05-01-new.md":
      "---\ntitle: New\npubDate: 2024-05-01\ndescription: d\nheroImage: /a.jpg\n---\nBody\n",
    "src/content/blog/2023-01-01-old.md":
      "---\ntitle: Old\npubDate: 2023-01-01\ndescription: d\nheroImage: /b.jpg\ntags: [x]\n---\n",
  };

  async function check() {
    const agent = signedIn();
    const _csrf = await tokenFrom(agent);
    return request(agent).post("/settings/check-posts").type("form").send({ _csrf });
  }

  it("lists the keys every post has and the ones Homepost won't write, with hints", async () => {
    settingsRow = { ...settingsRow, content_dir: "src/content/blog", branch: "live" };
    const asked = [];
    app.locals.githubApp = {
      repoReader: async (repo, { signal }) => {
        asked.push({ repo, signal });
        return {
          listMarkdown: async (dir) => (dir === "src/content/blog" ? Object.keys(POSTS) : []),
          readFile: async (path) => POSTS[path],
        };
      },
    };
    const res = await check();
    expect(res.status).toBe(200);
    expect(res.text).toContain('action="/settings/check-posts" method="POST"');
    expect(asked[0].repo).toEqual({
      installationId: "7",
      repoId: "8",
      repoFullName: "mona/blog",
      branch: "live",
    });
    expect(asked[0].signal).toBeInstanceOf(AbortSignal);
    expect(res.text).toContain("Checked 2 posts.");
    expect(res.text).toMatch(/Homepost writes\s<code>title<\/code>\./);
    expect(res.text).toMatch(
      /Every one has:\s<code>title<\/code>, <code>pubDate<\/code>, <code>description<\/code>, <code>heroImage<\/code>\./,
    );
    expect(res.text).toContain("<code>pubDate</code>: Choose pubDate as the date key.");
    expect(res.text).toMatch(/<code>description<\/code>: Choose description as the description/);
    expect(res.text).toMatch(/<code>heroImage<\/code>: Add it as extra front matter/);
    expect(res.text).not.toContain("<code>tags</code>:"); //not every post has tags
    expect(updates).toEqual([]);
    // The keys every post has are saved for publishing, and shown with a way to clear them
    expect(keySaves).toEqual([
      {
        source: "posts",
        keys: [{ key: "title" }, { key: "pubDate" }, { key: "description" }, { key: "heroImage" }],
      },
    ]);
    expect(res.text).toContain(
      "Everything you publish must have these keys, which every checked post has:",
    );
    expect(res.text).toContain('action="/settings/required-keys/clear" method="POST"');
    expect(res.text).toContain("My site doesn't need these");
  });

  it("shows the saved keys with their schema types, and clears them", async () => {
    settingsRow = {
      ...settingsRow,
      required_keys: {
        source: "schema",
        keys: [
          { key: "title", type: "string" },
          { key: "pubDate", type: "date" },
        ],
      },
    };
    const agent = signedIn();
    const page = await request(agent).get("/settings");
    expect(page.text).toContain(
      "Everything you publish must have these keys, from your site's schema:",
    );
    expect(page.text).toMatch(/<code>title<\/code> \(text\), <code>pubDate<\/code> \(a date\)\./);
    const _csrf = page.text.match(/name="_csrf" value="([\w-]+)"/)[1];
    const res = await request(agent)
      .post("/settings/required-keys/clear")
      .type("form")
      .send({ _csrf });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?keysCleared#post-check-title");
    expect(keySaves).toEqual([null]);

    settingsRow = { ...settingsRow, required_keys: null };
    const cleared = await request(agent).get("/settings?keysCleared");
    expect(cleared.text).toContain("Your content is published without checking for these keys.");
    expect(cleared.text).not.toContain("must have these keys");
  });

  it("refuses to clear the saved keys without the CSRF token", async () => {
    const res = await request(signedIn()).post("/settings/required-keys/clear").type("form");
    expect(res.status).toBe(403);
    expect(keySaves).toEqual([]);
  });

  it("saves the schema's required keys with their types, and nothing when the check fails", async () => {
    settingsRow = { ...settingsRow, content_dir: "src/content/blog" };
    const config = `const blog = defineCollection({
  schema: z.object({ title: z.string(), pubDate: z.coerce.date(), draft: z.boolean().optional() }),
});
export const collections = { blog };`;
    app.locals.githubApp = {
      repoReader: async () => ({
        listMarkdown: async () => [],
        readFile: async (path) => (path === "src/content.config.ts" ? config : null),
      }),
    };
    await check();
    expect(keySaves).toEqual([
      {
        source: "schema",
        keys: [
          { key: "title", type: "string" },
          { key: "pubDate", type: "date" },
        ],
      },
    ]);

    vi.spyOn(console, "error").mockImplementation(() => {});
    app.locals.githubApp = { repoReader: async () => Promise.reject(new Error("down")) };
    await check();
    expect(keySaves).toHaveLength(1);
  });

  it("says when the folder has no posts", async () => {
    app.locals.githubApp = {
      repoReader: async () => ({ listMarkdown: async () => [], readFile: async () => null }),
    };
    const res = await check();
    expect(res.status).toBe(200);
    expect(res.text).toContain("no posts found in the content folder");
  });

  it("checks against the content schema when the site has one", async () => {
    settingsRow = { ...settingsRow, content_dir: "src/content/blog" };
    const config = `import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";
const blog = defineCollection({
  loader: glob({ base: "./src/content/blog", pattern: "**/*.md" }),
  schema: ({ image }) => z.object({
    title: z.string(),
    pubDate: z.coerce.date(),
    category: z.enum(["notes", "essays"]),
    tags: z.string(),
    heroImage: image().optional(),
  }),
});
export const collections = { blog };`;
    const read = [];
    app.locals.githubApp = {
      repoReader: async () => ({
        listMarkdown: async () => Object.keys(POSTS),
        readFile: async (path) => {
          read.push(path);
          if (path === "src/content.config.ts") return config;
          const err = new Error("GitHub GET failed: 404");
          err.status = 404;
          throw err;
        },
      }),
    };
    const res = await check();
    expect(res.status).toBe(200);
    expect(read).toEqual(["src/content.config.ts"]); //no posts read
    expect(res.text).toMatch(
      /schema of the\s<code>blog<\/code>\scollection in\s<code>src\/content\.config\.ts<\/code>/,
    );
    expect(res.text).toContain("<code>title</code>: Homepost writes it");
    expect(res.text).toContain("<code>pubDate</code>: Homepost doesn't write it");
    expect(res.text).toContain("<code>tags</code>: Homepost writes it, with another type");
    expect(res.text).toContain("<code>pubDate</code>: Choose pubDate as the date key.");
    expect(res.text).toContain(
      "<code>category</code>: Add it as extra front matter with one of: notes, essays.",
    );
    expect(res.text).toContain(
      "<code>tags</code>: the schema expects text, Homepost writes a list of text.",
    );
    expect(res.text).not.toContain("<code>heroImage</code>");
    expect(imageKeySaves).toEqual([]); //a Hugo site keeps no image key

    // An Astro site's check saves the schema's image key, and /settings explains it
    settingsRow = { ...settingsRow, generator: "astro", front_matter: "yaml" };
    const astro = await check();
    expect(imageKeySaves).toEqual(["heroImage"]);
    expect(astro.text).toContain("Astro checks every post against src/content.config.ts");
    expect(astro.text).toContain(
      "An untitled post gets no title, which the blog template requires",
    );
    expect(astro.text).toContain("Choose Page bundle to fill heroImage");
    settingsRow = { ...settingsRow, path_template: "{slug}/index.md", image_key: "heroImage" };
    const bundle = await request(signedIn()).get("/settings");
    expect(bundle.text).toContain(
      "The first photo of each post goes into heroImage, next to index.md.",
    );
  });

  it("falls back to existing posts when the schema can't be read", async () => {
    settingsRow = { ...settingsRow, content_dir: "src/content/blog" };
    const files = {
      ...POSTS,
      "src/content/config.ts": "const blog = defineCollection({ schema: shared });",
    };
    app.locals.githubApp = {
      repoReader: async () => ({
        listMarkdown: async () => Object.keys(POSTS),
        readFile: async (path) => files[path] ?? null,
      }),
    };
    const res = await check();
    expect(res.status).toBe(200);
    expect(res.text).toContain("so this compares with your existing posts");
    expect(res.text).toContain("Checked 2 posts.");
  });

  it("shows a short message when GitHub fails, never the response", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    app.locals.githubApp = {
      repoReader: async () => ({
        listMarkdown: async () => {
          const err = new Error("GitHub GET /repos/mona/blog/git/trees/HEAD failed: 404");
          err.status = 404;
          err.body = "secret response body";
          throw err;
        },
      }),
    };
    const res = await check();
    expect(res.status).toBe(200);
    expect(res.text).toContain("Couldn't read your posts from GitHub. Try again in a moment.");
    expect(res.text).not.toContain("secret response body");
    expect(res.text).not.toContain("/git/trees/");
    expect(errors.mock.calls.flat().join(" ")).not.toContain("secret");
  });

  it("asks a user whose repo was removed to reconnect first", async () => {
    settingsRow = { ...settingsRow, repo_id: null, installation_id: null };
    app.locals.githubApp = {}; //no GitHub call
    const res = await check();
    expect(res.status).toBe(200);
    expect(res.text).toContain("Reconnect your repository to check your posts.");
  });

  it("refuses a POST without the CSRF token", async () => {
    const res = await request(signedIn()).post("/settings/check-posts").type("form").send({});
    expect(res.status).toBe(403);
  });
});

// What people post isn't always a note: /settings says "content" or "post", never "note(s)".
// Only the text a reader sees is checked, not ids, class names or other attributes.
describe("/settings wording", () => {
  const { GENERATORS } = require("../util/publishing");

  function visibleText(html) {
    return html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
  }

  function expectNoNotes(res) {
    expect(res.status).toBeLessThan(500);
    const text = visibleText(res.text);
    expect(text).toContain("Settings");
    expect(text.match(/\bnotes?\b/gi)).toBeNull();
  }

  const SCHEMA = `const blog = defineCollection({
  schema: ({ image }) => z.object({
    title: z.string(),
    description: z.string(),
    heroImage: image(),
    kind: z.enum(["a", "b"]),
  }),
});
export const collections = { blog };`;
  const POSTS = {
    "content/a.md": "---\ntitle: A\ndescription: d\nslug: a\n---\n",
    "content/b.md": "---\ntitle: B\ndescription: d\nslug: b\n---\n",
  };
  const ALL_FIELDS = "contentDir,pathTemplate,frontMatter,imageDir,imageUrl,extraFrontMatter";

  it.each(GENERATORS.map((g) => g.value))(
    "never says note on the %s settings",
    async (generator) => {
      Object.assign(settingsRow, {
        generator,
        draft: true,
        site_skips_drafts: true,
        hexo_deploys: true,
        image_key: "heroImage",
        required_keys: { source: "schema", keys: [{ key: "title", type: "string" }] },
      });
      // Connected without photos, saved after a switch, with every outcome notice
      mastodonRow = {
        instance: "https://m.example",
        account_handle: "@me",
        scopes: "write:statuses",
      };
      expectNoNotes(
        await request(signedIn()).get(
          `/settings?saved&changed=${ALL_FIELDS},dateKey,tagsKey,descriptionKey&keysCleared&mastodon=failed&openrouter=failed`,
        ),
      );
      mastodonRow = null;
      settingsRow.required_keys = { source: "posts", keys: [{ key: "title" }] };
      settingsRow.path_template = "{slug}/index.md";
      expectNoNotes(await request(signedIn()).get("/settings?mastodon=connected&openrouter=saved"));
      settingsRow.path_template = null;

      // Every validation error at once
      expectNoNotes(
        await save({
          generator,
          content_dir: "/abs",
          path_preset: "{slug}/index.md",
          front_matter: "toml",
          url_template: "not a url",
          image_dir: "/x",
          image_url: "x",
          branch: "-x",
          date_key: "created",
          extra_front_matter: "title: x\nnot a line",
        }),
      );

      // "Check against my posts", against a schema and then against posts
      const agent = signedIn();
      const _csrf = await tokenFrom(agent);
      for (const files of [{ "src/content.config.ts": SCHEMA }, POSTS]) {
        app.locals.githubApp = {
          repoReader: async () => ({
            listMarkdown: async () => Object.keys(files).filter((p) => p.endsWith(".md")),
            readFile: async (path) => files[path] ?? null,
          }),
        };
        settingsRow.content_dir = "content";
        const res = await request(agent).post("/settings/check-posts").type("form").send({ _csrf });
        expectNoNotes(res);
        expect(res.text).toContain('id="post-check"');
      }
    },
  );

  it("uses a URL placeholder and a back link that don't say notes", async () => {
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('placeholder="https://example.com/posts/{yyyy}/{mm}/{dd}/{slug}/"');
    expect(res.text).toContain('<a class="button" href="/">Back to the composer</a>');
    settingsRow.generator = "eleventy";
    const eleventy = await request(signedIn()).get("/settings");
    expect(eleventy.text).toContain("such as posts.11tydata.js, in the content folder");
  });
});
