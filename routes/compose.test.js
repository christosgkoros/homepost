import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const config = require("../config");
const ai = require("../util/ai");
const indexRouter = require("./index");
const { rateLimit } = require("express-rate-limit");
const { multipartForm } = require("../util/multipart");

let row;
let settings;
let userCount = 0;

beforeEach(() => {
  // contentDir is set: a NULL folder sends the composer to /setup/content (#84)
  row = {
    installationId: "1",
    repoId: "2",
    repoFullName: "mona/blog",
    contentDir: "content/notes",
  };
  settings = {
    get: async () => row,
    hasOpenRouterKey: vi.fn(async () => false),
    getOpenRouterKey: vi.fn(async () => null),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

// The real router with stubbed settings, signed in as a fresh user (so rate limits never bite)
function buildApp() {
  const app = express();
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.locals.settings = settings;
  app.locals.mastodonStore = { getConnection: async () => null };
  app.locals.githubApp = { repoIsPublic: async () => false };
  // Generous, so it never bites; the app's real limits are in util/rateLimit.js
  app.use(rateLimit({ windowMs: 60_000, limit: 10_000 }));
  app.use(express.urlencoded({ extended: false }));
  const id = `compose-${userCount++}`;
  app.use((req, res, next) => {
    req.user = { id, login: "mona" };
    req.isAuthenticated = () => true;
    next();
  });
  app.post("/", multipartForm);
  app.use("/", indexRouter);
  return app;
}

function suggest(fields = {}) {
  return request(buildApp())
    .post("/")
    .type("form")
    .send({ note: "A note", title: "", tags: "", action: "suggest", ...fields });
}

// Publishing with a stubbed installation token and commit; resolves to { res, commit }
async function publish(fields) {
  const github = require("../util/github");
  const commit = vi.spyOn(github, "commitFiles").mockResolvedValue({});
  const app = buildApp();
  app.locals.githubApp = { repoToken: async () => "ghs_token" };
  const res = await request(app)
    .post("/")
    .type("form")
    .send({ action: "publish", ...fields });
  return { res, commit };
}

function fakeSuggestion() {
  return vi
    .spyOn(ai, "populateWithAI")
    .mockImplementation(async (data) => ({ ...data, title: "Suggested", tags: "ai" }));
}

describe("composer without AI", () => {
  it("offers only Publish, with the title and tags optional", async () => {
    const res = await request(buildApp()).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain('data-ai="off"');
    expect(res.text).toContain("Title and tags are optional.");
    expect(res.text).not.toMatch(/name="title"[^>]*required/);
    expect(res.text).not.toContain("data-suggest");
    expect(res.text).toContain(">Publish</span>");
  });

  it("publishes an untitled note without tags, with its slug from the first words", async () => {
    const spy = fakeSuggestion();
    const { res, commit } = await publish({ note: "Coffee first, then code", title: "", tags: "" });
    expect(res.status).toBe(200);
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).not.toContain("done-title");
    expect(spy).not.toHaveBeenCalled();
    const [[{ path, content }], message] = commit.mock.calls[0];
    expect(path).toMatch(/^content\/notes\/\d{4}\/\d{2}\/\d{2}\/coffee-first-then-code-\d{6}\.md$/);
    expect(content).not.toContain("title");
    expect(content).toContain("tags = []");
    expect(message).toBe("Add an untitled note");
  });

  it("treats a blank title as no title", async () => {
    const { commit } = await publish({ note: "Hi", title: "   ", tags: "a" });
    expect(commit.mock.calls[0][0][0].path).toMatch(/\/hi-\d{6}\.md$/);
    expect(commit.mock.calls[0][0][0].content).not.toContain("title");
  });

  it("publishes when no action is sent (an older page)", async () => {
    const { res, commit } = await publish({ action: undefined, note: "Hi", title: "T", tags: "" });
    expect(res.text).toContain("<h1>Published</h1>");
    expect(commit.mock.calls[0][0][0].path).toMatch(/\/t\.md$/);
  });

  it("asks to connect OpenRouter on Suggest, calls no model and decrypts no key", async () => {
    const spy = fakeSuggestion();
    const res = await suggest();
    expect(res.status).toBe(200);
    expect(res.text).toContain("Connect OpenRouter in Settings to get suggestions");
    expect(res.text).toContain("A note</textarea>");
    expect(spy).not.toHaveBeenCalled();
    expect(settings.getOpenRouterKey).not.toHaveBeenCalled();
  });

  it("has no operator-wide AI fallback", async () => {
    expect(config).not.toHaveProperty("openai_token");
    expect(config).not.toHaveProperty("ai_gateway_url");
    expect(config).not.toHaveProperty("ai_gateway_key");
    expect(config).not.toHaveProperty("openai_model");
    expect(ai).not.toHaveProperty("envAvailable");

    const page = await request(buildApp()).get("/");
    expect(page.text).toContain('data-ai="off"');
    expect(settings.hasOpenRouterKey).toHaveBeenCalled();
  });

  it("is the no-AI composer when the key lookup fails", async () => {
    settings.hasOpenRouterKey.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await request(buildApp()).get("/");
    expect(page.status).toBe(200);
    expect(page.text).toContain('data-ai="off"');
  });
});

describe("keys the site needs", () => {
  it("stops an untitled note when every post has a title, committing nothing", async () => {
    row.requiredKeys = { source: "posts", keys: [{ key: "title" }, { key: "date" }] };
    const { res, commit } = await publish({ note: "Kept text", title: "", tags: "a b" });
    expect(res.status).toBe(200);
    expect(commit).not.toHaveBeenCalled();
    expect(res.text).toContain("data-missing-keys");
    expect(res.text).toMatch(/Your posts all have\s+a title, and this note wouldn't have it\./);
    expect(res.text).toContain("Nothing was published.");
    expect(res.text).toContain("Give the note a title.");
    expect(res.text).toContain('href="/settings#post-check-title"');
    expect(res.text).toContain("Kept text</textarea>");
    expect(res.text).toMatch(/name="tags"[^>]*value="a b"/);
  });

  it("names the schema's required keys this note won't have", async () => {
    row.requiredKeys = {
      source: "schema",
      keys: [
        { key: "title", type: "string" },
        { key: "pubDate", type: "date" },
        { key: "image", type: "image" },
      ],
    };
    const { res, commit } = await publish({ note: "Hi", title: "T", tags: "" });
    expect(commit).not.toHaveBeenCalled();
    expect(res.text).toMatch(
      /Your site's schema requires\s+<code>pubDate<\/code> and <code>image<\/code>, and this note wouldn't have them\./,
    );
    expect(res.text).not.toContain("Give the note a title.");
  });

  it("publishes a titled note, and any note once the keys are cleared", async () => {
    row.requiredKeys = { source: "posts", keys: [{ key: "title" }] };
    const titled = await publish({ note: "Hi", title: "T", tags: "" });
    expect(titled.res.text).toContain("<h1>Published</h1>");
    vi.restoreAllMocks();

    row.requiredKeys = null;
    const { res, commit } = await publish({ note: "Hi", title: "", tags: "" });
    expect(res.text).toContain("<h1>Published</h1>");
    expect(commit).toHaveBeenCalledOnce();
  });
});

describe("the public drafts warning in the composer", () => {
  const WARNING = "Your repository is public, so anyone can read drafts on GitHub";

  // The composer with repoIsPublic answering through isPublic
  function composer(isPublic) {
    const app = buildApp();
    const repoIsPublic = vi.fn(isPublic);
    app.locals.githubApp = { repoToken: async () => "ghs_token", repoIsPublic };
    return { app, repoIsPublic };
  }

  it("warns next to Save as draft when the repo is public", async () => {
    const { app, repoIsPublic } = composer(async () => true);
    const res = await request(app).get("/");
    expect(res.text).toContain(WARNING);
    expect(res.text.indexOf(WARNING)).toBeGreaterThan(res.text.indexOf("Save as draft"));
    expect(repoIsPublic).toHaveBeenCalledWith(
      { installationId: "1", repoId: "2", repoFullName: "mona/blog" },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("shows nothing when the repo is private", async () => {
    const { app } = composer(async () => false);
    const res = await request(app).get("/");
    expect(res.text).toContain("Save as draft");
    expect(res.text).not.toContain(WARNING);
  });

  it("shows nothing and still works when the visibility can't be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { app } = composer(async () =>
      Promise.reject(Object.assign(new Error("x"), { status: 503 })),
    );
    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Save as draft");
    expect(res.text).not.toContain(WARNING);
    expect(error).toHaveBeenCalledWith("Repository visibility lookup failed: 503");
  });

  it("keeps the warning on a re-render", async () => {
    const { app } = composer(async () => true);
    const res = await request(app).post("/").type("form").send({ note: "", action: "publish" });
    expect(res.text).toContain(WARNING);
  });

  it("publishes a draft without asking for the visibility, even when it can't be read", async () => {
    const github = require("../util/github");
    const commit = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const { app, repoIsPublic } = composer(async () => Promise.reject(new Error("down")));
    const res = await request(app)
      .post("/")
      .type("form")
      .send({ action: "publish", note: "Hi", draftChoice: "1", draft: "on" });
    expect(res.text).toContain("Saved as a draft");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(repoIsPublic).not.toHaveBeenCalled();
  });

  it("doesn't ask where drafts aren't offered", async () => {
    row = { ...row, generator: "eleventy" };
    const { app, repoIsPublic } = composer(async () => true);
    const res = await request(app).get("/");
    expect(res.text).not.toContain("Save as draft");
    expect(res.text).not.toContain(WARNING);
    expect(repoIsPublic).not.toHaveBeenCalled();
  });
});

describe("saving one note as a draft", () => {
  const box = /<input[^>]*name="draft"[^>]*>/;
  const ticked = (html) => / checked/.test(html.match(box)[0]);

  // Publishes with Mastodon connected; resolves to { res, commit, postStatus }
  async function publishShared(fields) {
    const github = require("../util/github");
    const commit = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const postStatus = vi.fn(async () => ({ id: "1", url: "https://m.example/1" }));
    const app = buildApp();
    app.locals.githubApp = { repoToken: async () => "ghs_token" };
    app.locals.mastodonStore = {
      getConnection: vi.fn(async () => ({ instance: "https://m.example", handle: "@m" })),
      getToken: vi.fn(async () => "t"),
      markUsed: async () => {},
    };
    app.locals.mastodonClient = { postStatus };
    const res = await request(app)
      .post("/")
      .type("form")
      .send({ action: "publish", note: "Hi there", title: "Hello", tags: "", ...fields });
    return { res, commit, postStatus, store: app.locals.mastodonStore };
  }

  it("starts the box from the draft setting", async () => {
    expect(ticked((await request(buildApp()).get("/")).text)).toBe(false);
    row = { ...row, draft: true };
    const res = await request(buildApp()).get("/");
    expect(ticked(res.text)).toBe(true);
    expect(res.text).toContain("Save as draft");
    expect(res.text).toContain('name="draftChoice"');
  });

  it("saves a ticked note as a draft against the setting, and shares it nowhere", async () => {
    const { res, commit, postStatus, store } = await publishShared({
      draftChoice: "1",
      draft: "on",
      shareChoice: "1",
      share: "Mastodon",
    });
    expect(commit.mock.calls[0][0][0].content).toContain("draft = true\n");
    expect(res.text).toContain("Saved as a draft");
    expect(res.text).not.toContain("Posted to");
    expect(res.text).not.toContain("View post");
    expect(postStatus).not.toHaveBeenCalled();
    expect(store.getToken).not.toHaveBeenCalled();
  });

  it("publishes an unticked note when drafts are the default", async () => {
    row = { ...row, draft: true };
    const { res, commit, postStatus } = await publishShared({
      draftChoice: "1",
      shareChoice: "1",
      share: "Mastodon",
    });
    expect(commit.mock.calls[0][0][0].content).toContain("draft = false\n");
    expect(res.text).toContain("<h1>Published</h1>");
    expect(postStatus).toHaveBeenCalledTimes(1);
  });

  it("uses the setting when the form has no draft box (an older page)", async () => {
    row = { ...row, draft: true };
    const { commit, postStatus } = await publishShared({});
    expect(commit.mock.calls[0][0][0].content).toContain("draft = true\n");
    expect(postStatus).not.toHaveBeenCalled();
  });

  it("keeps the choice through every re-render", async () => {
    row = { ...row, draft: true };
    const unticked = { draftChoice: "1" };
    const ticks = { draftChoice: "1", draft: "on" };
    // No AI: Suggest asks to connect OpenRouter
    expect(ticked((await suggest(unticked)).text)).toBe(false);
    row = { ...row, draft: false };
    expect(ticked((await suggest(ticks)).text)).toBe(true);
    // An empty note
    expect(ticked((await suggest({ ...ticks, note: "" })).text)).toBe(true);
    // A suggestion, and a failed one
    settings.hasOpenRouterKey.mockResolvedValue(true);
    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    fakeSuggestion();
    expect(ticked((await suggest(ticks)).text)).toBe(true);
    ai.populateWithAI.mockRejectedValue(new Error("No credits"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(ticked((await suggest(ticks)).text)).toBe(true);
    // A failed publish
    const github = require("../util/github");
    vi.spyOn(github, "commitFiles").mockRejectedValue(new Error("conflict"));
    const app = buildApp();
    app.locals.githubApp = { repoToken: async () => "ghs_token" };
    const res = await request(app)
      .post("/")
      .type("form")
      .send({ action: "publish", note: "Hi", ...ticks });
    expect(res.text).toContain("Could not publish note");
    expect(ticked(res.text)).toBe(true);
  });

  it("names Hugo's draft key under the box", async () => {
    const res = await request(buildApp()).get("/");
    expect(res.text).toContain("Drafts get draft = true, no post link, and aren't shared.");
  });

  it("has a draft box on a Jekyll site that names published: false", async () => {
    row = { ...row, generator: "jekyll", draft: true };
    const res = await request(buildApp()).get("/");
    expect(res.status).toBe(200);
    expect(ticked(res.text)).toBe(true);
    expect(res.text).toContain('name="draftChoice"');
    expect(res.text).toContain("Drafts get published: false, no post link, and aren't shared.");
    expect(res.text).not.toContain("draft = true");
  });

  it("saves a ticked note on a Jekyll site as published: false, and shares it nowhere", async () => {
    row = { ...row, generator: "jekyll", contentDir: "_posts", frontMatter: "yaml" };
    const { res, commit, postStatus } = await publishShared({
      draftChoice: "1",
      draft: "on",
      shareChoice: "1",
      share: "Mastodon",
    });
    const [{ path, content }] = commit.mock.calls[0][0];
    // Drafts stay in the content folder, not _drafts/
    expect(path).toMatch(/^_posts\//);
    expect(content).toContain("\npublished: false\n");
    expect(content).not.toContain("draft");
    expect(res.text).toContain("Saved as a draft");
    expect(res.text).not.toContain("View post");
    expect(postStatus).not.toHaveBeenCalled();
  });

  it("publishes an unticked note on a Jekyll site with no published line, and shares it", async () => {
    row = {
      ...row,
      generator: "jekyll",
      draft: true,
      frontMatter: "yaml",
      urlTemplate: "https://blog.example/{slug}/",
    };
    const { res, commit, postStatus } = await publishShared({
      draftChoice: "1",
      shareChoice: "1",
      share: "Mastodon",
    });
    const content = commit.mock.calls[0][0][0].content;
    expect(content).not.toContain("published");
    expect(content).not.toContain("draft");
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).toContain("https://blog.example/hello/");
    expect(postStatus).toHaveBeenCalledTimes(1);
  });

  it("has no draft box on an Other site", async () => {
    row = { ...row, generator: "other", draft: true };
    const res = await request(buildApp()).get("/");
    expect(res.status).toBe(200);
    expect(res.text).not.toMatch(box);
    expect(res.text).not.toContain("Save as draft");
    expect(res.text).not.toContain('name="draftChoice"');
  });

  it("publishes a note sent with draft=on on an Other site, with its link and sharing", async () => {
    row = { ...row, generator: "other", draft: true, urlTemplate: "https://blog.example/{slug}/" };
    const { res, commit, postStatus } = await publishShared({
      draftChoice: "1",
      draft: "on",
      shareChoice: "1",
      share: "Mastodon",
    });
    const content = commit.mock.calls[0][0][0].content;
    expect(content).not.toContain("draft");
    expect(content).not.toContain("published");
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).not.toContain("Saved as a draft");
    expect(res.text).toContain("https://blog.example/hello/");
    expect(postStatus).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(postStatus.mock.calls[0])).toContain("https://blog.example/hello/");
  });
});

describe("composer with AI", () => {
  it("suggests with the user's OpenRouter key, model and blog description", async () => {
    row = { ...row, aiModel: "anthropic/claude-x", blogDescription: "bees" };
    settings.hasOpenRouterKey.mockResolvedValue(true);
    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    const spy = fakeSuggestion();

    const page = await request(buildApp()).get("/");
    expect(page.text).toContain('data-ai="on"');
    expect(page.text).toContain("Suggest title &amp; tags");
    expect(settings.getOpenRouterKey).not.toHaveBeenCalled(); //only decrypted to suggest

    const res = await suggest();
    expect(res.text).toContain('value="Suggested"');
    expect(spy.mock.calls[0][1]).toEqual({
      apiKey: "sk-or-user",
      model: "anthropic/claude-x",
      blogDescription: "bees",
    });
  });

  it("renders the hidden badges and alert spot the script fills in place", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    const page = await request(buildApp()).get("/");
    expect(page.text).toMatch(/<span class="badge" data-ai-badge="title" hidden>AI<\/span>/);
    expect(page.text).toMatch(/<span class="badge" data-ai-badge="tags" hidden>AI<\/span>/);
    expect(page.text).toMatch(/<div class="alert" role="alert" data-error hidden><\/div>/);
    expect(page.text).toContain("data-hint");

    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    fakeSuggestion();
    const res = await suggest();
    expect(res.text).toContain('<span class="badge" data-ai-badge="title">AI</span>');
    expect(res.text).toContain("Review the suggestions, edit anything you like, then publish.");
  });

  it("Suggest fills only the empty field", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    // The real populateWithAI keeps what the user typed; the stub mirrors it
    vi.spyOn(ai, "populateWithAI").mockImplementation(async (data) => ({
      ...data,
      tags: data.tags || "ai",
    }));
    const res = await suggest({ title: "Mine" });
    expect(res.text).toContain('value="Mine"');
    expect(res.text).toContain('value="ai"');
    expect(ai.populateWithAI.mock.calls[0][0]).toMatchObject({ title: "Mine", tags: "" });
  });

  it("Suggest with both fields filled in calls no model and publishes nothing", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    const spy = fakeSuggestion();
    const res = await suggest({ title: "Mine", tags: "a" });
    expect(res.text).toContain('value="Mine"');
    expect(res.text).not.toContain("Published");
    expect(spy).not.toHaveBeenCalled();
    expect(settings.getOpenRouterKey).not.toHaveBeenCalled();
  });

  it("Publish with AI connected publishes an untitled note without asking for suggestions", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    const spy = fakeSuggestion();
    const { res, commit } = await publish({ note: "🎉🎉", title: "", tags: "" });
    expect(res.text).toContain("<h1>Published</h1>");
    expect(spy).not.toHaveBeenCalled();
    expect(settings.getOpenRouterKey).not.toHaveBeenCalled();
    // Only emoji: the slug is the time
    expect(commit.mock.calls[0][0][0].path).toMatch(/\/\d{2}\/\d{6}\.md$/);
  });

  it("records when the user's key was last used, and a failure there doesn't fail the suggestion", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    settings.markOpenRouterUsed = vi.fn(async () => {});
    fakeSuggestion();
    await suggest();
    expect(settings.markOpenRouterUsed).toHaveBeenCalledTimes(1);

    settings.markOpenRouterUsed.mockRejectedValue(new Error('value "sk-or-user" rejected'));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await suggest();
    expect(res.text).toContain('value="Suggested"');
    expect(log).toHaveBeenCalledWith("Recording the last use of OpenRouter failed");
    expect(JSON.stringify(log.mock.calls)).not.toContain("sk-or-user");
  });

  it("records no use when the suggestion fails", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    settings.markOpenRouterUsed = vi.fn(async () => {});
    vi.spyOn(ai, "populateWithAI").mockRejectedValue(new Error("No credits"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await suggest();
    expect(settings.markOpenRouterUsed).not.toHaveBeenCalled();
  });

  it("shows and logs only the provider's error message", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    const error = Object.assign(new Error("Incorrect API key provided"), {
      response: { body: "secret response body" },
    });
    vi.spyOn(ai, "populateWithAI").mockRejectedValue(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await suggest();
    expect(res.text).toContain("Could not generate title/tags: Incorrect API key provided");
    expect(log).toHaveBeenCalledWith("AI suggestion failed: Incorrect API key provided");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret response body");
  });
});

describe("photos", () => {
  const seg = (marker, payload) => {
    const body = Buffer.from(payload);
    return Buffer.concat([Buffer.from([0xff, marker, 0, body.length + 2]), body]);
  };
  // A JPEG with an EXIF block that holds a location, and a PNG
  const JPEG = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe1, "Exif\0\0GPS 37.97N 23.72E"),
    seg(0xda, [1, 1, 0, 0, 63, 0]),
    Buffer.from([0x12, 0xff, 0xd9]),
  ]);
  // A well-formed PNG (signature, IHDR, IEND), as util/images.js walks its chunks; CRCs aren't
  // checked there, so they are zero
  const chunk = (type, data = []) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), Buffer.from(data), Buffer.alloc(4)]);
  };
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]),
    chunk("IEND"),
  ]);

  // A multipart composer post; photos is [[slot, buffer, alt]]
  function send(app, fields, photos = []) {
    const req = request(app).post("/");
    for (const [name, value] of Object.entries(fields)) req.field(name, value);
    for (const [slot, buffer, alt] of photos) {
      req.attach(`photo_${slot}`, buffer, "IMG_0001.HEIC");
      req.field(`alt_${slot}`, alt);
    }
    return req;
  }

  async function publishPhotos(photos, fields = {}) {
    const github = require("../util/github");
    const commit = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const app = buildApp();
    app.locals.githubApp = { repoToken: async () => "ghs_token" };
    const all = { action: "publish", note: "Beach day", title: "Beach", ...fields };
    const res = await send(app, all, photos);
    return { res, commit };
  }

  const TWO = [
    [1, JPEG, "Waves at [sunset]"],
    [3, PNG, ""],
  ];

  it("commits the note and two photos in one commit, by date under static/images", async () => {
    const { res, commit } = await publishPhotos(TWO);
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).toContain("with 2 photos");
    expect(res.text).toContain("1 photo has no alt text");
    expect(commit).toHaveBeenCalledTimes(1);
    const [files, message] = commit.mock.calls[0];
    expect(message).toBe("Beach");
    const [note, jpeg, png] = files;
    const day = note.path.match(/^content\/notes\/(\d{4}\/\d{2}\/\d{2})\/beach\.md$/)[1];
    expect(jpeg.path).toBe(`static/images/${day}/beach-1.jpg`);
    expect(png.path).toBe(`static/images/${day}/beach-2.png`);
    expect(note.content).toContain(
      `Beach day\n\n![Waves at \\[sunset\\]](/images/${day}/beach-1.jpg)\n\n![](/images/${day}/beach-2.png)\n`,
    );
    // EXIF and its location are gone; the PNG is as uploaded
    expect(jpeg.content.includes("GPS")).toBe(false);
    expect(jpeg.content.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))).toBe(true);
    expect(png.content.equals(PNG)).toBe(true);
  });

  it("hands the committed photos, metadata stripped, with type and alt text to the networks", async () => {
    const social = require("../util/social");
    const share = vi.spyOn(social, "postEverywhere").mockResolvedValue([
      {
        network: "Bluesky",
        ok: true,
        url: "https://bsky.app/profile/x/post/1",
        notes: ["Left out 1 photo over Bluesky's 1 MB limit"],
      },
    ]);
    const { res, commit } = await publishPhotos(TWO);
    const [, jpeg] = commit.mock.calls[0][0];
    const [, , , { photos }] = share.mock.calls[0];
    expect(photos).toEqual([
      { bytes: jpeg.content, type: "image/jpeg", alt: "Waves at [sunset]" },
      { bytes: PNG, type: "image/png", alt: "" },
    ]);
    expect(photos[0].bytes.includes("GPS")).toBe(false);
    expect(res.text).toContain("Posted to Bluesky");
    expect(res.text).toContain("Bluesky: Left out 1 photo over Bluesky's 1 MB limit");
  });

  it("publishes a Jekyll note with Jekyll's defaults to _posts, its photo under assets/images", async () => {
    // What picking Jekyll on /settings from fresh Hugo defaults saves (util/publishing.js)
    const { GENERATOR_DEFAULTS } = require("../util/publishing");
    row = { ...row, generator: "jekyll", ...GENERATOR_DEFAULTS.jekyll };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 12, 8, 30) });
    try {
      const { res, commit } = await publishPhotos([[1, JPEG, "Gate"]], {
        title: "Squeaky gate fixed",
        note: "Oiled it.",
      });
      expect(res.text).toContain("<h1>Published</h1>");
      const [note, photo] = commit.mock.calls[0][0];
      expect(note.path).toBe("_posts/2026-05-12-squeaky-gate-fixed.md");
      expect(note.content).toMatch(/^---\ntitle: "Squeaky gate fixed"\n/);
      expect(note.content).toContain('\nlayout: "post"\n---\n');
      expect(photo.path).toBe("assets/images/2026/05/12/squeaky-gate-fixed-1.jpg");
      expect(note.content).toContain("![Gate](/assets/images/2026/05/12/squeaky-gate-fixed-1.jpg)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes an Eleventy note with its defaults to content/blog, its photo under public/images", async () => {
    const { GENERATOR_DEFAULTS } = require("../util/publishing");
    row = { ...row, generator: "eleventy", ...GENERATOR_DEFAULTS.eleventy, draft: true };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 12, 8, 30) });
    try {
      const { res, commit } = await publishPhotos([[1, JPEG, "Gate"]], {
        title: "Squeaky gate fixed",
        note: "Oiled it.",
      });
      expect(res.text).toContain("<h1>Published</h1>");
      const [note, photo] = commit.mock.calls[0][0];
      expect(note.path).toBe("content/blog/squeaky-gate-fixed.md");
      expect(note.content).toMatch(/^---\ntitle: "Squeaky gate fixed"\n/);
      // No draft or published line, and no extra front matter: the folder's data file adds those
      expect(note.content).not.toMatch(/draft|published|layout/);
      expect(photo.path).toBe("public/images/2026/05/12/squeaky-gate-fixed-1.jpg");
      expect(note.content).toContain("![Gate](/images/2026/05/12/squeaky-gate-fixed-1.jpg)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes a Hexo note with its defaults to source/_posts, its photo under source/images", async () => {
    const { GENERATOR_DEFAULTS } = require("../util/publishing");
    row = { ...row, generator: "hexo", ...GENERATOR_DEFAULTS.hexo, draft: false };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 12, 8, 30) });
    try {
      const { res, commit } = await publishPhotos([[1, JPEG, "Gate"]], {
        title: "Squeaky gate fixed",
        note: "Oiled it.",
      });
      expect(res.text).toContain("<h1>Published</h1>");
      const [note, photo] = commit.mock.calls[0][0];
      expect(note.path).toBe("source/_posts/squeaky-gate-fixed.md");
      expect(note.content).toMatch(/^---\ntitle: "Squeaky gate fixed"\n/);
      expect(note.content).not.toMatch(/draft|published|layout/);
      expect(photo.path).toBe("source/images/2026/05/12/squeaky-gate-fixed-1.jpg");
      expect(note.content).toContain("![Gate](/images/2026/05/12/squeaky-gate-fixed-1.jpg)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes a Zola note to content/blog with its tags under [taxonomies]", async () => {
    const { GENERATOR_DEFAULTS } = require("../util/publishing");
    row = { ...row, generator: "zola", ...GENERATOR_DEFAULTS.zola, draft: false };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 12, 8, 30) });
    try {
      const { res, commit } = await publishPhotos([[1, JPEG, "Gate"]], {
        title: "Squeaky gate fixed",
        note: "Oiled it.",
        tags: "home diy",
      });
      expect(res.text).toContain("<h1>Published</h1>");
      const [note, photo] = commit.mock.calls[0][0];
      expect(note.path).toBe("content/blog/squeaky-gate-fixed.md");
      expect(note.content).toMatch(/^\+\+\+\ntitle = "Squeaky gate fixed"\ndate = \S+Z\n/);
      expect(note.content).toContain('draft = false\n[taxonomies]\ntags = ["home","diy"]\n+++\n');
      expect(photo.path).toBe("static/images/2026/05/12/squeaky-gate-fixed-1.jpg");
      expect(note.content).toContain("![Gate](/images/2026/05/12/squeaky-gate-fixed-1.jpg)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes an Astro note with its defaults to src/content/blog, its photo under public/images", async () => {
    const { GENERATOR_DEFAULTS } = require("../util/publishing");
    // As setup saves it for the template's schema, outside a page bundle
    row = { ...row, generator: "astro", ...GENERATOR_DEFAULTS.astro, imageKey: "heroImage" };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 12, 8, 30) });
    try {
      const { res, commit } = await publishPhotos([[1, JPEG, "Gate"]], {
        title: "Squeaky gate fixed",
        note: "Oiled it. Quiet now.",
        tags: "home diy",
      });
      expect(res.text).toContain("<h1>Published</h1>");
      const [note, photo] = commit.mock.calls[0][0];
      expect(note.path).toBe("src/content/blog/squeaky-gate-fixed.md");
      expect(note.content).toMatch(
        /^---\ntitle: "Squeaky gate fixed"\ndescription: "Oiled it\."\npubDate: "\S+Z"\ntags: \["home", "diy"\]\n---\n/,
      );
      expect(note.content).not.toContain("heroImage");
      expect(note.content).not.toContain("draft");
      expect(photo.path).toBe("public/images/2026/05/12/squeaky-gate-fixed-1.jpg");
      expect(note.content).toContain("![Gate](/images/2026/05/12/squeaky-gate-fixed-1.jpg)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts an Astro page bundle's first photo in the schema's image key", async () => {
    const { GENERATOR_DEFAULTS } = require("../util/publishing");
    row = {
      ...row,
      generator: "astro",
      ...GENERATOR_DEFAULTS.astro,
      pathTemplate: "{slug}/index.md",
      imageKey: "heroImage",
    };
    const { commit } = await publishPhotos([[1, JPEG, "Gate"]], { title: "Squeaky gate fixed" });
    const [note, photo] = commit.mock.calls[0][0];
    expect(note.path).toBe("src/content/blog/squeaky-gate-fixed/index.md");
    expect(photo.path).toBe("src/content/blog/squeaky-gate-fixed/squeaky-gate-fixed-1.jpg");
    expect(note.content).toContain('\nheroImage: "./squeaky-gate-fixed-1.jpg"\n---\n');
    // Without a photo, no heroImage
    const { commit: textOnly } = await publishPhotos([], { title: "No photo" });
    expect(textOnly.mock.calls.at(-1)[0][0].content).not.toContain("heroImage");
  });

  it("commits each photo where the body references its slot, and posts the text without them", async () => {
    const github = require("../util/github");
    const commit = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const app = buildApp();
    app.locals.githubApp = { repoToken: async () => "ghs_token" };
    const postStatus = vi.fn(async () => ({ url: "https://m.example/@me/1" }));
    app.locals.mastodonStore = {
      getConnection: async () => ({ instance: "https://m.example" }),
      getToken: async () => "token",
      markUsed: async () => {},
    };
    app.locals.mastodonClient = { postStatus };
    const note = "![the sea](photo:3)\n\nBeach day.\n\n![ignored](photo:2)\n\nBye.";
    const res = await send(app, { action: "publish", note, title: "Beach" }, TWO);

    expect(res.text).toContain("<h1>Published</h1>");
    const [content] = commit.mock.calls[0][0].map((file) => file.content);
    const day = commit.mock.calls[0][0][0].path.match(/(\d{4}\/\d{2}\/\d{2})/)[1];
    expect(content).toContain(
      `+++\n![](/images/${day}/beach-2.png)\n\nBeach day.\n\nBye.\n\n` +
        `![Waves at \\[sunset\\]](/images/${day}/beach-1.jpg)\n`,
    );
    expect(content).not.toContain("photo:");
    const [, , status] = postStatus.mock.calls[0];
    expect(status).toMatch(/^Beach day\.\n\nBye\.($|\n\n)/);
    expect(status).not.toContain("photo:");
  });

  it("commits the photos in the saved photo folder, linked with the saved prefix", async () => {
    row = { ...row, imageDir: "assets/images", imageUrl: "/myrepo/assets/images" };
    const { res, commit } = await publishPhotos(TWO);
    expect(res.text).toContain("<h1>Published</h1>");
    const [note, jpeg, png] = commit.mock.calls[0][0];
    const day = note.path.match(/^content\/notes\/(\d{4}\/\d{2}\/\d{2})\/beach\.md$/)[1];
    expect(jpeg.path).toBe(`assets/images/${day}/beach-1.jpg`);
    expect(png.path).toBe(`assets/images/${day}/beach-2.png`);
    expect(note.content).toContain(
      `![Waves at \\[sunset\\]](/myrepo/assets/images/${day}/beach-1.jpg)\n\n` +
        `![](/myrepo/assets/images/${day}/beach-2.png)\n`,
    );
  });

  it("puts the photos next to index.md in a page bundle", async () => {
    row = { ...row, pathTemplate: "{slug}/index.md" };
    const { commit } = await publishPhotos(TWO);
    const [note, jpeg, png] = commit.mock.calls[0][0];
    expect(note.path).toBe("content/notes/beach/index.md");
    expect(jpeg.path).toBe("content/notes/beach/beach-1.jpg");
    expect(png.path).toBe("content/notes/beach/beach-2.png");
    expect(note.content).toContain("![Waves at \\[sunset\\]](beach-1.jpg)\n\n![](beach-2.png)\n");
  });

  it("refuses a file that isn't a photo, whatever it is called, and commits nothing", async () => {
    const pdf = Buffer.from("%PDF-1.7 renamed");
    const { res, commit } = await publishPhotos([[1, pdf, "A receipt"]]);
    expect(commit).not.toHaveBeenCalled();
    expect(res.text).toContain(
      "Could not publish note: Photos must be JPEG, PNG, WebP or GIF files.",
    );
    expect(res.text).toContain("Beach day</textarea>");
    expect(res.text).toContain("Add it again before you publish");
    expect(res.text).toContain('value="A receipt"');
  });

  it("says on a suggestion re-render that the photos must be added again, keeping the alt texts", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(true);
    settings.getOpenRouterKey.mockResolvedValue("sk-or-user");
    fakeSuggestion();
    const res = await send(buildApp(), { action: "suggest", note: "Beach day" }, TWO);
    expect(res.text).toContain('value="Suggested"');
    expect(res.text).toContain("Your 2 photos weren't kept. Add them again before you publish.");
    expect(res.text).toContain('name="alt_1" value="Waves at [sunset]"');
  });

  it("publishes a multipart note without photos exactly as a urlencoded one", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-04T05:06:07Z"), toFake: ["Date"] });
    try {
      const fields = { note: "Coffee\r\nfirst", title: "Morning", tags: "a b" };
      const plain = await publish(fields);
      const { commit } = await publishPhotos([], fields);
      expect(commit.mock.calls.at(-1)[0]).toEqual(plain.commit.mock.calls[0][0]);
      expect(commit.mock.calls.at(-1)[0]).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the photo slots and no photo notice on the plain composer", async () => {
    const page = await request(buildApp()).get("/");
    expect(page.text).toContain('enctype="multipart/form-data"');
    expect(page.text).toContain('name="photo_4"');
    expect(page.text).not.toContain('name="photo_5"');
    expect(page.text).not.toContain("kept. Add");
  });
});
