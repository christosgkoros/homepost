import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { createSetupRouter } = require("./setup");
const indexRouter = require("./index");
const github = require("../util/github");
const { commitAuthor } = indexRouter;

const user = { id: "1", githubUserId: "42", login: "mona", name: "Mona" };
// A user who finished setup
const connected = {
  installationId: "99",
  repoId: "7",
  repoFullName: "mona/b",
  contentDir: "content/notes",
};

// withastro/astro examples/blog/src/content.config.ts
const ASTRO_BLOG_SCHEMA = `import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const blog = defineCollection({
	loader: glob({ base: './src/content/blog', pattern: '**/*.{md,mdx}' }),
	schema: ({ image }) =>
		z.object({
			title: z.string(),
			description: z.string(),
			pubDate: z.coerce.date(),
			updatedDate: z.coerce.date().optional(),
			heroImage: image().optional(),
		}),
});

export const collections = { blog };
`;

function memorySettings(initial) {
  let row = initial;
  return {
    get row() {
      return row;
    },
    get: async () => row || null,
    saveInstallation: async (userId, installationId) => {
      row = { installationId, repoId: null, repoFullName: null };
    },
    saveRepo: async (userId, repo) => {
      row = { ...row, repoId: String(repo.id), repoFullName: repo.fullName };
    },
    saveSetup: vi.fn(async (userId, values) => {
      row = { ...row, ...values };
    }),
    saveRequiredKeys: vi.fn(async (userId, requiredKeys) => {
      row = { ...row, requiredKeys };
    }),
  };
}

// A repo root for githubApp.repoReader: { "name": "text" }, or reject to make listing it fail
function stubReader(files = {}, { reject } = {}) {
  return vi.fn(async () => {
    if (reject) throw reject;
    return {
      listRoot: async () =>
        Object.entries(files).map(([name, text]) => ({ name, type: "file", size: text.length })),
      listMarkdown: async (dir) =>
        Object.keys(files).filter((name) => name.startsWith(`${dir}/`) && name.endsWith(".md")),
      readFile: async (name) => files[name] ?? null,
    };
  });
}

function buildApp({
  settings,
  repos = [],
  account = { id: 42, type: "User" },
  repoReader = stubReader(),
  capped = false,
  selection = async () => "selected",
}) {
  const githubApp = {
    listRepos: vi.fn(async () => ({ repos, capped })),
    getInstallationAccount: vi.fn(async () => account),
    getRepositorySelection: vi.fn(selection),
    repoToken: vi.fn(async () => "ghs_repo-token"),
    repoReader,
  };
  require("../config").github_app_slug = "notes"; //routes/index.js reads config directly
  const app = express();
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.locals.settings = settings;
  app.locals.githubApp = githubApp;
  app.locals.mastodonStore = { getConnection: async () => null, getToken: async () => null };
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.user = user;
    req.isAuthenticated = () => true;
    next();
  });
  app.use("/", indexRouter);
  app.use(
    "/setup",
    createSetupRouter({ config: { github_app_slug: "notes" }, settings, githubApp }),
  );
  return { app, githubApp };
}

describe("setup", () => {
  it("shows a user with no installation what the App can do before its install page", async () => {
    const { app, githubApp } = buildApp({ settings: memorySettings() });
    expect((await request(app).get("/")).headers.location).toBe("/setup");
    const res = await request(app).get("/setup");
    expect(res.status).toBe(200);
    expect(res.text).toContain(
      "Homepost will be able to write files to the one repository you pick, and nothing else.",
    );
    expect(res.text).toContain("No GitHub token is stored.");
    expect(res.text).toContain(
      'href="https://github.com/christosgkoros/homepost/blob/main/SECURITY.md"',
    );
    expect(res.text).toMatch(
      /<a class="button button-primary" href="https:\/\/github\.com\/apps\/notes\/installations\/new">Continue<\/a>/,
    );
    expect(res.text).toMatch(/<form action="\/auth\/logout" method="POST">.*Cancel and sign out/);
    expect(githubApp.listRepos).not.toHaveBeenCalled();
  });

  it("records the installation from the setup callback and picks the only repo", async () => {
    const settings = memorySettings();
    const { app, githubApp } = buildApp({ settings, repos: [{ id: 7, fullName: "mona/blog" }] });

    const res = await request(app).get("/setup/github?installation_id=99&setup_action=install");
    expect(res.headers.location).toBe("/setup");
    expect(githubApp.getInstallationAccount).toHaveBeenCalledWith("99");
    expect(settings.row.installationId).toBe("99");

    expect((await request(app).get("/setup")).headers.location).toBe("/setup/content");
    expect(settings.row).toEqual({ installationId: "99", repoId: "7", repoFullName: "mona/blog" });
  });

  it("refuses an installation on someone else's account", async () => {
    const settings = memorySettings();
    const { app } = buildApp({ settings, account: { id: 1000, type: "User" } });
    const res = await request(app).get("/setup/github?installation_id=99");
    expect(res.status).toBe(403);
    expect(settings.row).toBeUndefined();
  });

  it("lets the user pick one of several repos, and only one the installation covers", async () => {
    const settings = memorySettings({ installationId: "99" });
    const repos = [
      { id: 7, fullName: "mona/blog" },
      { id: 8, fullName: "mona/other" },
    ];
    const { app } = buildApp({ settings, repos });

    const page = await request(app).get("/setup");
    expect(page.status).toBe(200);
    expect(page.text).toContain("mona/other");

    await request(app).post("/setup").type("form").send({ repo_id: "123" });
    expect(settings.row.repoId).toBeUndefined();

    const res = await request(app).post("/setup").type("form").send({ repo_id: "8" });
    expect(res.headers.location).toBe("/setup/content");
    expect(settings.row).toMatchObject({ repoId: "8", repoFullName: "mona/other" });
  });

  describe("when the App was given all repositories", () => {
    const repos = [
      { id: 7, fullName: "mona/blog" },
      { id: 8, fullName: "mona/other" },
    ];
    const NOTICE = "Homepost only needs your blog's repository";

    it("suggests Only select repositories, with a link to the installation, and still sets up", async () => {
      const settings = memorySettings({ installationId: "99" });
      const { app, githubApp } = buildApp({ settings, repos, selection: async () => "all" });
      const page = await request(app).get("/setup");
      expect(page.status).toBe(200);
      expect(page.text).toContain(NOTICE);
      expect(page.text).toContain('href="https://github.com/settings/installations/99"');
      expect(page.text).toContain("mona/other");
      expect(githubApp.getRepositorySelection).toHaveBeenCalledWith("99", {
        signal: expect.any(AbortSignal),
      });

      const res = await request(app).post("/setup").type("form").send({ repo_id: "7" });
      expect(res.headers.location).toBe("/setup/content");
      expect(settings.row).toMatchObject({ repoId: "7", repoFullName: "mona/blog" });
    });

    it("says nothing for selected repositories", async () => {
      const settings = memorySettings({ installationId: "99" });
      const { app } = buildApp({ settings, repos });
      const page = await request(app).get("/setup");
      expect(page.text).toContain("mona/other");
      expect(page.text).not.toContain(NOTICE);
    });

    it("says nothing when GitHub can't be reached, logging the status only", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const settings = memorySettings({ installationId: "99" });
      const selection = async () => Promise.reject(Object.assign(new Error("x"), { status: 502 }));
      const { app } = buildApp({ settings, repos, selection });
      const page = await request(app).get("/setup");
      expect(page.status).toBe(200);
      expect(page.text).toContain("mona/other");
      expect(page.text).not.toContain(NOTICE);
      expect(error).toHaveBeenCalledWith("Installation lookup failed: 502");
      error.mockRestore();
    });
  });

  it("says when the picker stopped at the cap", async () => {
    const settings = memorySettings({ installationId: "99" });
    const repos = [
      { id: 7, fullName: "mona/blog" },
      { id: 8, fullName: "mona/other" },
    ];
    const { app } = buildApp({ settings, repos, capped: true });
    const page = await request(app).get("/setup");
    expect(page.text).toContain("Only the first 1,000 repositories are listed.");
    expect(page.text).toContain("choose Only select repositories on GitHub");

    const uncapped = buildApp({ settings, repos }).app;
    expect((await request(uncapped).get("/setup")).text).not.toContain("Only the first");
  });
});

describe("where notes go", () => {
  // Picked a repo, no folder yet
  const picked = () => memorySettings({ ...connected, contentDir: null, branch: "live" });

  it("sends a user with no folder from the composer to the folder step, publishing nothing", async () => {
    const { app, githubApp } = buildApp({ settings: picked() });
    expect((await request(app).get("/")).headers.location).toBe("/setup/content");
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const res = await request(app)
      .post("/")
      .type("form")
      .send({ note: "Hi", title: "Hi", tags: "a" });
    expect(res.headers.location).toBe("/setup/content");
    expect(githubApp.repoToken).not.toHaveBeenCalled();
    expect(commitFile).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("sends a user without a repo back to /setup", async () => {
    const { app } = buildApp({ settings: memorySettings({ installationId: "99" }) });
    expect((await request(app).get("/setup/content")).headers.location).toBe("/setup");
    const res = await request(app).post("/setup/content").type("form").send({ content_dir: "x" });
    expect(res.headers.location).toBe("/setup");
  });

  const checked = (text) => text.match(/name="generator" value="(\w+)" checked/)?.[1];

  it("suggests Hugo and content for a Hugo repo, reading it with a read-only reader", async () => {
    const repoReader = stubReader({ "hugo.toml": 'baseURL = "https://b.example/"' });
    const { app } = buildApp({ settings: picked(), repoReader });
    const res = await request(app).get("/setup/content");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Where should notes go?");
    expect(checked(res.text)).toBe("hugo");
    expect(res.text).toMatch(/type="text" name="content_dir" value="content"/);
    expect(res.text).not.toContain('name="image_url"');
    expect(repoReader).toHaveBeenCalledWith(
      { installationId: "99", repoId: "7", repoFullName: "mona/b" },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("suggests Jekyll, _posts and the _config.yml baseurl and url for a Jekyll repo", async () => {
    const repoReader = stubReader({
      "_config.yml": 'title: Blog\nbaseurl: "/blog" # project site\nurl: https://mona.github.io\n',
    });
    const { app } = buildApp({ settings: picked(), repoReader });
    const res = await request(app).get("/setup/content");
    expect(checked(res.text)).toBe("jekyll");
    expect(res.text).toMatch(/name="content_dir" value="_posts"/);
    expect(res.text).toContain('name="image_url" value="/blog/assets/images"');
    expect(res.text).toContain(
      'name="url_template" value="https://mona.github.io/blog/{yyyy}/{mm}/{dd}/{slug}.html"',
    );
  });

  it("suggests Hugo and content, as before, when GitHub fails", async () => {
    const repoReader = stubReader({}, { reject: new Error("GitHub POST failed: 500") });
    const { app } = buildApp({ settings: picked(), repoReader });
    const res = await request(app).get("/setup/content");
    expect(res.status).toBe(200);
    expect(checked(res.text)).toBe("hugo");
    expect(res.text).toMatch(/name="content_dir" value="content"/);
  });

  it("also suggests Hugo when listing the root fails after the token", async () => {
    const repoReader = vi.fn(async () => ({
      listRoot: async () => {
        throw new Error("timeout");
      },
      readFile: async () => null,
    }));
    const { app } = buildApp({ settings: picked(), repoReader });
    expect(checked((await request(app).get("/setup/content")).text)).toBe("hugo");
  });

  it("shows no generator notice for Hugo and Jekyll repos", async () => {
    for (const files of [{ "hugo.toml": "" }, { "_config.yml": "" }, {}]) {
      const { app } = buildApp({ settings: picked(), repoReader: stubReader(files) });
      const res = await request(app).get("/setup/content");
      expect(res.text).not.toContain("This looks like a");
      expect(res.text).not.toContain('role="alert"');
    }
  });

  it("selects Hexo with source/_posts and the post URL from _config.yml", async () => {
    const repoReader = stubReader({
      "_config.yml": "url: https://h.example\n",
      "package.json": '{"dependencies":{"hexo":"^7"}}',
    });
    const { app } = buildApp({ settings: picked(), repoReader });
    const res = await request(app).get("/setup/content");
    expect(checked(res.text)).toBe("hexo");
    expect(res.text).toMatch(/name="content_dir" value="source\/_posts"/);
    expect(res.text).toContain(
      'name="url_template" value="https://h.example/{yyyy}/{mm}/{dd}/{slug}/"',
    );
    expect(res.text).toContain("From your _config.yml, for Hexo:");
    expect(res.text).not.toContain("This looks like");
    expect(res.text).not.toContain('role="alert"');
    expect(res.text).not.toContain('name="hexo_deploys"');
  });

  it("warns about hexo deploy at setup and saves it for Hexo only", async () => {
    const repoReader = stubReader({
      "_config.yml": "url: https://h.example\ndeploy:\n  type: git\n  repo: x\n",
      "package.json": '{"dependencies":{"hexo":"^7"}}',
    });
    const settings = picked();
    const { app } = buildApp({ settings, repoReader });
    const page = await request(app).get("/setup/content");
    expect(page.text).toContain('role="alert"');
    expect(page.text).toContain("deploys this site from a computer with hexo deploy");
    expect(page.text).toContain('<input type="hidden" name="hexo_deploys" value="on">');

    await request(app).post("/setup/content").type("form").send({
      generator: "hexo",
      content_dir: "content",
      url_template: "https://h.example/{yyyy}/{mm}/{dd}/{slug}/",
      hexo_deploys: "on",
    });
    expect(settings.saveSetup.mock.calls[0][1]).toEqual({
      generator: "hexo",
      contentDir: "source/_posts",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      imageDir: "source/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      urlTemplate: "https://h.example/{yyyy}/{mm}/{dd}/{slug}/",
      siteSkipsDrafts: false,
      hexoDeploys: true,
      tagsKey: null,
    });
    await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "hugo", content_dir: "content", hexo_deploys: "on" });
    expect(settings.saveSetup.mock.calls[1][1].hexoDeploys).toBe(false);
  });

  it("selects Zola with content/blog and the post URL from config.toml, without the Other notice", async () => {
    const repoReader = stubReader({
      "config.toml": 'base_url = "https://z.example"\ntaxonomies = [{ name = "tags" }]\n',
    });
    const { app } = buildApp({ settings: picked(), repoReader });
    const res = await request(app).get("/setup/content");
    expect(checked(res.text)).toBe("zola");
    expect(res.text).toMatch(/name="content_dir" value="content\/blog"/);
    expect(res.text).toContain('name="url_template" value="https://z.example/blog/{slug}/"');
    expect(res.text).toContain("From your Zola config: Post links will look like");
    expect(res.text).toContain("needs an _index.md section file");
    expect(res.text).not.toContain("This looks like");
    expect(res.text).not.toContain('role="alert"');
    expect(res.text).not.toContain('name="zola_no_tags"');
  });

  it("says why a Zola site with no tags taxonomy gets no tags, and saves the tags key none", async () => {
    const repoReader = stubReader({ "zola.toml": 'base_url = "https://z.example"\n' });
    const settings = picked();
    const { app } = buildApp({ settings, repoReader });
    const page = await request(app).get("/setup/content");
    expect(page.text).toContain('role="alert"');
    expect(page.text).toContain("Your Zola config defines no tags taxonomy");
    expect(page.text).toContain('<input type="hidden" name="zola_no_tags" value="on">');

    await request(app).post("/setup/content").type("form").send({
      generator: "zola",
      content_dir: "content",
      url_template: "https://z.example/blog/{slug}/",
      zola_no_tags: "on",
    });
    expect(settings.saveSetup.mock.calls[0][1]).toEqual({
      generator: "zola",
      contentDir: "content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "toml",
      imageDir: "static/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      urlTemplate: "https://z.example/blog/{slug}/",
      siteSkipsDrafts: false,
      hexoDeploys: false,
      tagsKey: "none",
    });
    await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "zola", content_dir: "content/blog" });
    expect(settings.saveSetup.mock.calls[1][1].tagsKey).toBe("tags");
  });

  it("selects Eleventy with content/blog for an Eleventy repo, without the Other notice", async () => {
    const repoReader = stubReader({ "eleventy.config.js": "" });
    const { app } = buildApp({ settings: picked(), repoReader });
    const res = await request(app).get("/setup/content");
    expect(checked(res.text)).toBe("eleventy");
    expect(res.text).toMatch(/name="content_dir" value="content\/blog"/);
    expect(res.text).not.toContain("This looks like");
    expect(res.text).not.toContain('role="alert"');
  });

  it("saves Eleventy with its defaults", async () => {
    const settings = picked();
    const { app } = buildApp({ settings });
    const res = await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "eleventy", content_dir: "content" });
    expect(res.headers.location).toBe("/");
    // content is Hugo's default folder, so it follows the site type
    expect(settings.saveSetup.mock.calls[0][1]).toEqual({
      generator: "eleventy",
      contentDir: "content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      imageDir: "public/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      urlTemplate: null,
      siteSkipsDrafts: false,
      hexoDeploys: false,
      tagsKey: null,
    });
  });

  it("carries a detected drafts preprocessor to the saved Eleventy settings", async () => {
    const repoReader = stubReader({
      "eleventy.config.js": 'eleventyConfig.addPreprocessor("drafts", "*", (data) => {});',
    });
    const settings = picked();
    const { app } = buildApp({ settings, repoReader });
    const page = await request(app).get("/setup/content");
    expect(page.text).toContain('<input type="hidden" name="site_skips_drafts" value="on">');

    await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "eleventy", content_dir: "content/blog", site_skips_drafts: "on" });
    expect(settings.saveSetup.mock.calls[0][1].siteSkipsDrafts).toBe(true);
    // Only for Eleventy
    await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "hugo", content_dir: "content", site_skips_drafts: "on" });
    expect(settings.saveSetup.mock.calls[1][1].siteSkipsDrafts).toBe(false);
  });

  it("sends no drafts field for an Eleventy config without the preprocessor", async () => {
    const repoReader = stubReader({ "eleventy.config.js": "export default function () {}" });
    const { app } = buildApp({ settings: picked(), repoReader });
    const page = await request(app).get("/setup/content");
    expect(page.text).not.toContain('name="site_skips_drafts"');
  });

  it("suggests Astro with the keys its content schema names, and saves them", async () => {
    const repoReader = stubReader({
      "package.json": JSON.stringify({ dependencies: { astro: "5" } }),
      "astro.config.mjs": "export default defineConfig({\n  site: 'https://example.com',\n});\n",
      "src/content.config.ts": ASTRO_BLOG_SCHEMA,
    });
    const settings = picked();
    const { app } = buildApp({ settings, repoReader });
    const res = await request(app).get("/setup/content");
    expect(checked(res.text)).toBe("astro");
    expect(res.text).toMatch(/name="content_dir" value="src\/content\/blog"/);
    expect(res.text).not.toContain("which Homepost has no preset for yet");
    expect(res.text).toContain(
      "From your src/content.config.ts, for Astro: pubDate, description, heroImage.",
    );
    expect(res.text).toContain("tags are written anyway");
    expect(res.text).toContain("Post links will look like https://example.com/blog/{slug}/.");
    const hidden = Object.fromEntries(
      [...res.text.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => m.slice(1)),
    );
    expect(hidden).toMatchObject({
      schema_read: "on",
      date_key: "pubDate",
      tags_key: "",
      description_key: "description",
      image_key: "heroImage",
    });
    const save = await request(app)
      .post("/setup/content")
      .type("form")
      .send({ ...hidden, generator: "astro", content_dir: "src/content/blog" });
    expect(save.headers.location).toBe("/");
    expect(settings.saveSetup.mock.calls[0][1]).toMatchObject({
      generator: "astro",
      contentDir: "src/content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      imageDir: "public/images",
      urlTemplate: "https://example.com/blog/{slug}/",
      dateKey: "pubDate",
      tagsKey: "tags",
      descriptionKey: "description",
      imageKey: "heroImage",
    });
    // The check at the end of setup reads the same schema
    const [, required] = settings.saveRequiredKeys.mock.calls[0];
    expect(required.keys.map(({ key }) => key)).toEqual(["title", "description", "pubDate"]);
  });

  it("keeps a folder saved before when the site type is the same", async () => {
    const settings = memorySettings({ ...connected, contentDir: "content/notes" });
    const { app } = buildApp({ settings });
    const res = await request(app).get("/setup/content");
    expect(res.text).toMatch(/name="content_dir" value="content\/notes"/);
  });

  it("saves the typed folder without trailing slashes, with Hugo's defaults", async () => {
    const settings = picked();
    const { app } = buildApp({ settings });
    const res = await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "hugo", content_dir: " content/posts/ " });
    expect(res.headers.location).toBe("/");
    expect(settings.saveSetup).toHaveBeenCalledWith("1", {
      generator: "hugo",
      contentDir: "content/posts",
      pathTemplate: "{yyyy}/{mm}/{dd}/{slug}.md",
      frontMatter: "toml",
      imageDir: "static/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      urlTemplate: null,
      siteSkipsDrafts: false,
      hexoDeploys: false,
      tagsKey: null,
    });
    expect((await request(app).get("/")).status).toBe(200);
  });

  it("checks the saved settings against the site's posts and saves the keys they all have", async () => {
    const repoReader = stubReader({
      "content/posts/a.md": "---\ntitle: A\ndate: 2024-01-01\nlayout: post\n---\n",
      "content/posts/b.md": "---\ntitle: B\nlayout: post\n---\n",
    });
    const settings = picked();
    const { app } = buildApp({ settings, repoReader });
    const res = await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "hugo", content_dir: "content/posts" });
    expect(res.headers.location).toBe("/");
    expect(repoReader).toHaveBeenLastCalledWith(
      { installationId: "99", repoId: "7", repoFullName: "mona/b", branch: "live" },
      { signal: expect.any(AbortSignal) },
    );
    expect(settings.saveRequiredKeys).toHaveBeenCalledWith("1", {
      source: "posts",
      keys: [{ key: "title" }, { key: "layout" }],
    });
  });

  it("finishes setup without saving keys when the check fails", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const repoReader = stubReader({}, { reject: new Error("GitHub POST failed: 500") });
    const settings = picked();
    const { app } = buildApp({ settings, repoReader });
    const res = await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "hugo", content_dir: "content/posts" });
    expect(res.headers.location).toBe("/");
    expect(settings.saveSetup).toHaveBeenCalled();
    expect(settings.saveRequiredKeys).not.toHaveBeenCalled();
    expect(errors.mock.calls.flat().join(" ")).not.toContain("500");
  });

  it("saves Jekyll with its defaults and the values read from _config.yml", async () => {
    const settings = picked();
    const { app } = buildApp({ settings });
    const res = await request(app).post("/setup/content").type("form").send({
      generator: "jekyll",
      content_dir: "_posts",
      image_url: "/blog/assets/images",
      url_template: "https://mona.github.io/blog/{yyyy}/{mm}/{dd}/{slug}.html",
    });
    expect(res.headers.location).toBe("/");
    expect(settings.saveSetup.mock.calls[0][1]).toEqual({
      generator: "jekyll",
      contentDir: "_posts",
      pathTemplate: "{yyyy}-{mm}-{dd}-{slug}.md",
      frontMatter: "yaml",
      imageDir: "assets/images",
      imageUrl: "/blog/assets/images",
      extraFrontMatter: [{ key: "layout", value: "post" }],
      urlTemplate: "https://mona.github.io/blog/{yyyy}/{mm}/{dd}/{slug}.html",
      siteSkipsDrafts: false,
      hexoDeploys: false,
      tagsKey: null,
    });
    // Lands in the composer ready to publish
    expect((await request(app).get("/")).status).toBe(200);
  });

  it("moves the suggested folder with the site type, and ignores the Jekyll values for Hugo", async () => {
    const settings = picked();
    const { app } = buildApp({ settings });
    await request(app).post("/setup/content").type("form").send({
      generator: "hugo",
      content_dir: "_posts",
      image_url: "/blog/assets/images",
      url_template: "https://mona.github.io/blog/{slug}.html",
    });
    expect(settings.row).toMatchObject({ contentDir: "content", imageUrl: "/images" });
    expect(settings.row.urlTemplate).toBeNull();

    await request(app)
      .post("/setup/content")
      .type("form")
      .send({ generator: "jekyll", content_dir: "content" });
    expect(settings.row).toMatchObject({ generator: "jekyll", contentDir: "_posts" });
  });

  it.each([
    [{ generator: "hugo", content_dir: "content/../secret" }, "contain . or .. segments"],
    [{ generator: "hugo", content_dir: "" }, "Enter a content folder"],
    [{ generator: "hugo", content_dir: "/etc" }, "must be relative"],
    [
      { generator: "gatsby", content_dir: "content" },
      "Choose Hugo, Jekyll, Eleventy, Hexo, Zola, Astro or Other",
    ],
    [
      { generator: "jekyll", content_dir: "_posts", image_url: "/a/../b" },
      "can't contain . or .. segments",
    ],
    [
      { generator: "jekyll", content_dir: "_posts", url_template: "http://x.example/{slug}" },
      "must be an https URL",
    ],
  ])("rejects %j, re-rendering the step with it and saving nothing", async (body, message) => {
    const settings = picked();
    const { app } = buildApp({ settings });
    const res = await request(app).post("/setup/content").type("form").send(body);
    expect(res.status).toBe(400);
    expect(res.text).toContain('role="alert"');
    expect(res.text).toContain(message);
    expect(res.text).toContain(`name="content_dir" value="${body.content_dir}"`);
    expect(settings.saveSetup).not.toHaveBeenCalled();
  });
});

describe("reconnecting", () => {
  // What settings look like after the uninstall webhook cleared them
  const cleared = () => memorySettings({ installationId: null, repoId: null, repoFullName: null });

  it("shows the composer with a reconnect link once the repo is gone", async () => {
    const { app } = buildApp({ settings: cleared() });
    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Reconnect your repository");
    expect(res.text).toContain('href="https://github.com/apps/notes/installations/new"');
  });

  it("also asks after only the repo was removed from the installation", async () => {
    const { app } = buildApp({ settings: memorySettings({ installationId: "99", repoId: null }) });
    expect((await request(app).get("/")).text).toContain("Reconnect your repository");
  });

  it("keeps the note and publishes nothing", async () => {
    const { app, githubApp } = buildApp({ settings: cleared() });
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const res = await request(app)
      .post("/")
      .type("form")
      .send({ note: "Unsent thought", title: "Hi", tags: "a" });
    expect(res.status).toBe(200);
    expect(res.text).toContain("Reconnect your repository");
    expect(res.text).toContain("Unsent thought");
    expect(githubApp.repoToken).not.toHaveBeenCalled();
    expect(commitFile).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("does not show the link to a connected user", async () => {
    const settings = memorySettings({ ...connected });
    const { app } = buildApp({ settings });
    expect((await request(app).get("/")).text).not.toContain("Reconnect your repository");
  });
});

describe("publishing", () => {
  it("commits to the chosen repo with a repo token, authored by the user", async () => {
    const settings = memorySettings({ ...connected });
    const { app, githubApp } = buildApp({ settings });
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    // The Mastodon post after publishing goes nowhere
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await request(app)
      .post("/")
      .type("form")
      .send({ note: "Hi", title: "Hi", tags: "a" });

    expect(res.status).toBe(200);
    expect(githubApp.repoToken).toHaveBeenCalledWith({ installationId: "99", repoId: "7" });
    expect(commitFile.mock.calls[0][2]).toEqual({
      repo: "mona/b",
      token: "ghs_repo-token",
      author: { name: "Mona", email: "42+mona@users.noreply.github.com" },
      branch: "",
    });
    const [[{ path, content }]] = commitFile.mock.calls[0];
    expect(path).toMatch(/^content\/notes\/\d{4}\/\d\d\/\d\d\/hi\.md$/);
    expect(content).toMatch(/^\+\+\+\n/);
    vi.restoreAllMocks();
  });

  async function publishWith(saved) {
    const settings = memorySettings({ ...connected, ...saved });
    const { app } = buildApp({ settings });
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const postStatus = vi.fn(async () => ({ id: "1" }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    app.locals.mastodonStore = {
      getConnection: async () => ({ instance: "https://m.example", handle: "@mona@m.example" }),
      getToken: async () => "t",
    };
    app.locals.mastodonClient = { postStatus };
    const res = await request(app)
      .post("/")
      .type("form")
      .send({ note: "Hi there", title: "Hello world", tags: "a" });
    const status = postStatus.mock.calls[0]?.[2];
    vi.restoreAllMocks();
    return { res, commitFile, status };
  }

  it("publishes with the user's folder, format, branch and URL template", async () => {
    const { res, commitFile, status } = await publishWith({
      contentDir: "blog/posts",
      frontMatter: "yaml",
      urlTemplate: "https://b.example/{yyyy}/{slug}/",
      branch: "live",
      draft: false,
    });
    const [[{ path, content }], , target] = commitFile.mock.calls[0];
    expect(path).toMatch(/^blog\/posts\/\d{4}\/\d\d\/\d\d\/hello-world\.md$/);
    const year = path.split("/")[2];
    expect(content).toMatch(/^---\ntitle: "Hello world"\n/);
    expect(content).toContain("draft: false\n");
    expect(target.branch).toBe("live");
    const link = `https://b.example/${year}/hello-world/`;
    expect(status).toBe(`Hi there\n\n${link}`);
    expect(res.text).toContain(`href="${link}"`);
  });

  it("commits drafts with draft = true, links them nowhere and shares them nowhere", async () => {
    const { res, commitFile, status } = await publishWith({
      urlTemplate: "https://b.example/{slug}/",
      draft: true,
    });
    expect(commitFile.mock.calls[0][0][0].content).toContain("draft = true\n");
    expect(status).toBeUndefined();
    expect(res.text).toContain("Saved as a draft");
    expect(res.text).not.toContain("https://b.example/");
  });

  it("falls back to the login when the user has no name", () => {
    expect(commitAuthor({ githubUserId: "5", login: "x", name: null }).name).toBe("x");
  });
});
