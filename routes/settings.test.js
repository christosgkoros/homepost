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
let listContentFolders;
const realGitHubApp = app.locals.githubApp;

beforeEach(() => {
  listContentFolders = vi.fn(async () => []);
  app.locals.githubApp = { listContentFolders };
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
    expect(res.text).toMatch(/value="content" checked/);
    expect(res.text).toContain('value="https://blog.example/notes/{yyyy}/{mm}/{dd}/{slug}/"');
    expect(res.text).toMatch(/value="toml" checked/);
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
      ],
    ]);

    const page = await request(signedIn()).get("/settings?saved");
    expect(page.text).toContain("Settings saved.");
  });

  it("saves an empty branch as the default branch and an empty template as no links", async () => {
    const res = await save({ ...VALID, url_template: "", branch: "", draft: undefined });
    expect(res.status).toBe(302);
    expect(updates).toEqual([["1", "content/posts", "yaml", "", null, false, "{slug}/index.md"]]);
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

  describe("content folder choice", () => {
    const checked = (html) => [...html.matchAll(/value="([^"]*)" checked/g)].map((m) => m[1]);

    it("lists the repo's folders and keeps the saved one selected", async () => {
      settingsRow.content_dir = "content/posts";
      settingsRow.branch = "live";
      listContentFolders.mockResolvedValue(["content/blog", "content/posts"]);
      const res = await request(signedIn()).get("/settings");
      expect(res.status).toBe(200);
      expect(res.text).toContain('value="content/blog"');
      expect(res.text).toContain("Another folder");
      expect(checked(res.text)).toContain("content/posts");
      expect(checked(res.text)).not.toContain("_other");
      expect(listContentFolders).toHaveBeenCalledWith({
        installationId: "7",
        repoId: "8",
        repoFullName: "mona/blog",
        branch: "live",
      });
    });

    it("keeps a saved folder that doesn't exist yet, as another folder", async () => {
      settingsRow.content_dir = "content/later";
      listContentFolders.mockResolvedValue(["content/blog"]);
      const res = await request(signedIn()).get("/settings");
      expect(checked(res.text)).toContain("_other");
      expect(res.text).toMatch(/name="content_dir_other" value="content\/later"/);
    });

    it("suggests the content root for a NULL folder, listed before the repo's folders", async () => {
      listContentFolders.mockResolvedValue(["content/blog"]);
      const res = await request(signedIn()).get("/settings");
      expect(checked(res.text).filter((v) => v.startsWith("content") || v === "_other")).toEqual([
        "content",
      ]);
      expect(res.text).toContain('value="content/blog"');
    });

    it("saves a listed folder or a typed one", async () => {
      listContentFolders.mockResolvedValue(["content/blog"]);
      await save({ ...VALID, content_dir: "content/blog" });
      await save({ ...VALID, content_dir: "_other", content_dir_other: "content/new/" });
      expect(updates.map((params) => params[1])).toEqual(["content/blog", "content/new"]);
    });

    it("still offers the content root and a typed folder when the listing fails", async () => {
      settingsRow.content_dir = "content/posts";
      vi.spyOn(console, "error").mockImplementation(() => {});
      listContentFolders.mockRejectedValue(new Error("GitHub GET /x failed: 502"));
      const res = await request(signedIn()).get("/settings");
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/Couldn.{1,5}t read the repository/);
      expect(res.text).not.toContain("502");
      expect(res.text).toContain('value="content"');
      expect(checked(res.text)).toContain("_other");
      expect(res.text).toMatch(/name="content_dir_other" value="content\/posts"/);
    });

    it("re-renders a typed invalid folder with the choices", async () => {
      listContentFolders.mockResolvedValue(["content/blog"]);
      const res = await save({ ...VALID, content_dir: "_other", content_dir_other: "a/../b" });
      expect(res.status).toBe(400);
      expect(res.text).toContain('value="content/blog"');
      expect(res.text).toMatch(/name="content_dir_other" value="a\/..\/b"/);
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
