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
const { getPool } = require("../db/pool");
const app = require("../app");

const USER = { id: "1", github_user_id: "42", github_login: "mona", name: "Mona" };
let settingsRow;
let updates;
const realGitHubApp = app.locals.githubApp;

beforeEach(() => {
  app.locals.githubApp = {}; //the settings page makes no GitHub calls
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
  vi.spyOn(getPool(config.database_url), "query").mockImplementation(async (sql, params) => {
    if (sql.includes("FROM users")) return { rows: [USER] };
    if (sql.includes("FROM settings")) return { rows: settingsRow ? [settingsRow] : [] };
    if (sql.includes("FROM mastodon_connections")) return { rows: [] };
    if (sql.includes("FROM secrets")) return { rows: [] }; //no OpenRouter key
    if (sql.includes("UPDATE settings SET content_dir")) {
      updates.push(params);
      return { rows: [] };
    }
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

async function save(fields) {
  const agent = signedIn();
  const _csrf = await tokenFrom(agent);
  return request(agent)
    .post("/settings")
    .type("form")
    .send({ _csrf, ...fields });
}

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
    expect(res.text).toMatch(/value="toml" checked/);
    expect(res.text).toContain("Save new notes as drafts by default");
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
      ],
    ]);

    const page = await request(signedIn()).get("/settings?saved");
    expect(page.text).toContain("Settings saved.");
  });

  it("saves an empty branch as the default branch and an empty template as no links", async () => {
    const res = await save({ ...VALID, url_template: "", branch: "", draft: undefined });
    expect(res.status).toBe(302);
    expect(updates).toEqual([
      ["1", "content/posts", "yaml", "", null, false, "{slug}/index.md", "hugo"],
    ]);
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

  it.each(["jekyll", "other"])("hides the draft box on a %s site", async (generator) => {
    settingsRow.generator = generator;
    settingsRow.draft = true;
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(new RegExp(`name="generator" value="${generator}" checked`));
    expect(res.text).not.toContain('name="draft"');
    expect(res.text).not.toContain("Save new notes as drafts by default");
  });

  it("saves Jekyll, and never a draft default with it", async () => {
    const res = await save({ ...VALID, generator: "jekyll" });
    expect(res.status).toBe(302);
    expect(updates[0][5]).toBe(false);
    expect(updates[0][7]).toBe("jekyll");
  });

  it("rejects an unknown site generator and saves nothing", async () => {
    const res = await save({ ...VALID, generator: "astro" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("Choose Hugo, Jekyll or Other Markdown site.");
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
    expect(res.text).toContain(`content/${yyyy}/${mm}/${dd}/my-note.md`);
    expect(res.text).toContain("content/my-note.md");
    expect(res.text).toContain("content/my-note/index.md");
    expect(res.text).toContain(`content/${yyyy}-${mm}-${dd}-my-note.md`);
    expect(res.text).toMatch(/value="custom">/);
  });

  it("shows a saved custom layout in the custom field", async () => {
    settingsRow.path_template = "{yyyy}/{slug}.md";
    settingsRow.content_dir = "posts";
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toMatch(/value="custom" checked/);
    expect(res.text).toContain('name="path_template" value="{yyyy}/{slug}.md"');
    expect(res.text).toContain("posts/my-note/index.md");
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
