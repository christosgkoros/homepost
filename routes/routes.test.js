import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const indexRouter = require("./index");
const { createAuthRouter } = require("./auth");

const authRouter = createAuthRouter({
  config: { github_app_client_id: "test-client-id", github_allowed_logins: [] },
  users: {},
});
const { LIMITS, MESSAGE } = require("../util/rateLimit");

// Nobody has connected Mastodon unless a test says otherwise
const noMastodon = { getConnection: async () => null, getToken: async () => null };

// The real routers behind a stand-in for Passport; x-test-user signs the request in
function buildApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  // As in production: without it every render recompiles the template, and the rate-limit
  // tests render the composer hundreds of times
  app.set("view cache", true);
  app.locals.settings = {
    get: async () => ({ installationId: "1", repoId: "2", contentDir: "content/notes" }),
  };
  app.locals.mastodonStore = noMastodon;
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    const id = req.get("x-test-user");
    req.user = id ? { id, email: `${id}@example.com` } : undefined;
    req.isAuthenticated = () => Boolean(id);
    req.session = { save: (done) => done() };
    next();
  });
  app.use("/", indexRouter);
  app.use("/auth", authRouter);
  return app;
}

const app = buildApp();

async function hit(times, send) {
  const statuses = [];
  for (let i = 0; i < times; i++) {
    statuses.push((await send()).status);
  }
  return statuses;
}

function expect429(res) {
  expect(res.status).toBe(429);
  expect(res.type).toBe("text/html");
  expect(res.text).toContain("Slow down");
  expect(res.text).toContain(MESSAGE);
  expect(res.text).toContain("<title>Homepost</title>"); //the normal layout
}

describe("rate limits", () => {
  it("limits /login per IP", async () => {
    const ip = "198.51.100.1";
    const statuses = await hit(LIMITS.signIn.limit, () =>
      request(app).get("/login").set("X-Forwarded-For", ip),
    );
    expect(statuses.every((status) => status === 200)).toBe(true);

    expect429(await request(app).get("/login").set("X-Forwarded-For", ip));
    // Another client is not affected
    expect((await request(app).get("/login").set("X-Forwarded-For", "198.51.100.2")).status).toBe(
      200,
    );
  });

  it("limits /auth/* per IP", async () => {
    const ip = "198.51.100.3";
    const statuses = await hit(LIMITS.signIn.limit, () =>
      request(app).get("/auth/github").set("X-Forwarded-For", ip),
    );
    expect(statuses.every((status) => status === 302)).toBe(true); //off to GitHub

    expect429(await request(app).get("/auth/github").set("X-Forwarded-For", ip));
    expect429(await request(app).post("/auth/logout").set("X-Forwarded-For", ip));
  });

  it("limits GET / per IP", async () => {
    const ip = "198.51.100.4";
    const composer = (from) =>
      request(app).get("/").set("X-Forwarded-For", from).set("x-test-user", "u1");
    expect((await composer(ip)).status).toBe(200);

    // GET / and POST / share one pages limiter, so use up the rest of this IP's budget with
    // signed-out POSTs: each is a bare redirect to /login. Rendering the composer hundreds of
    // times instead made this test time out on a busy machine.
    const statuses = await hit(LIMITS.pages.limit - 1, () =>
      request(app).post("/").set("X-Forwarded-For", ip),
    );
    expect(statuses.every((status) => status === 302)).toBe(true);

    expect429(await composer(ip));
    // Another client is not affected
    expect((await composer("198.51.100.6")).status).toBe(200);
  });

  it("limits POST / per signed-in user, whatever their IP", async () => {
    let n = 0;
    const postAs = (user) =>
      request(app)
        .post("/")
        .set("X-Forwarded-For", `203.0.113.${n++ % 250}`)
        .set("x-test-user", user)
        .type("form")
        .send({ note: "" }); //renders the empty composer, no AI call or commit

    const statuses = await hit(LIMITS.publish.limit, () => postAs("alice"));
    expect(statuses.every((status) => status === 200)).toBe(true);

    expect429(await postAs("alice"));
    // Another user still gets through
    expect((await postAs("bob")).status).toBe(200);
  });

  it("does not count signed-out POST / against a user", async () => {
    const res = await request(app).post("/").set("X-Forwarded-For", "198.51.100.5");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });
});

describe("POST / publishing", () => {
  const github = require("../util/github");
  const publish = (user) =>
    request(app)
      .post("/")
      .set("x-test-user", user)
      .type("form")
      .send({ title: "Hello world", note: "A note", tags: "a" });

  beforeEach(() => {
    app.locals.githubApp = { repoToken: async () => "ghs_repo-token" };
    vi.spyOn(github, "commitFiles").mockResolvedValue({});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete app.locals.githubApp;
  });

  // The signed-in user's connection, as db/mastodon.js returns it, keyed by user id
  function connect(connections) {
    app.locals.mastodonStore = {
      getConnection: vi.fn(async (id) => connections[id]?.connection || null),
      getToken: vi.fn(async (id) => connections[id]?.token || null),
    };
  }

  function mastodonClient(postStatus) {
    app.locals.mastodonClient = { postStatus: vi.fn(postStatus) };
    return app.locals.mastodonClient;
  }

  const connection = { instance: "https://mastodon.example", handle: "@me@mastodon.example" };

  afterEach(() => {
    app.locals.mastodonStore = noMastodon;
    delete app.locals.mastodonClient;
  });

  it("posts with the signed-in user's connected account and links the post", async () => {
    connect({
      "publisher-1": { connection, token: "token-1" },
      "publisher-x": { connection: { ...connection, instance: "https://other.example" } },
    });
    const client = mastodonClient(async () => ({ id: "1", url: "https://mastodon.example/@me/1" }));

    const res = await publish("publisher-1");

    expect(res.status).toBe(200);
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).toContain("Posted to Mastodon");
    expect(res.text).toContain('href="https://mastodon.example/@me/1"');
    expect(client.postStatus).toHaveBeenCalledOnce();
    const [instance, token, status] = client.postStatus.mock.calls[0];
    expect(instance).toBe("https://mastodon.example");
    expect(token).toBe("token-1");
    expect(status).toMatch(/^A note/);
  });

  it("still publishes when Mastodon fails, showing only the HTTP status", async () => {
    connect({ "publisher-3": { connection, token: "token-3" } });
    mastodonClient(async () => {
      const { MastodonError } = require("../util/mastodon");
      throw new MastodonError("Mastodon post failed: HTTP 503 token-3 {body}", { status: 503 });
    });

    const res = await publish("publisher-3");

    expect(res.status).toBe(200);
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).toContain("Couldn't post to Mastodon: HTTP 503");
    expect(res.text).not.toContain("token-3");
    expect(res.text).not.toContain("{body}");
  });

  it("still publishes when the connection can't be loaded", async () => {
    app.locals.mastodonStore = {
      getConnection: async () => {
        throw new Error("database down");
      },
    };
    const client = mastodonClient(async () => ({ id: "1" }));

    const res = await publish("publisher-4");

    expect(res.status).toBe(200);
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).toContain("Couldn't post to Mastodon");
    expect(res.text).not.toContain("database down");
    expect(client.postStatus).not.toHaveBeenCalled();
  });

  it("records when the repo and Mastodon were last used, and a failure there fails nothing", async () => {
    const settings = app.locals.settings;
    const fail = vi.fn(async () => {
      throw new Error("database down");
    });
    app.locals.settings = { ...settings, markRepoUsed: fail };
    connect({ "publisher-6": { connection, token: "token-6" } });
    app.locals.mastodonStore.markUsed = fail;
    mastodonClient(async () => ({ id: "1", url: "https://mastodon.example/@me/1" }));
    try {
      const res = await publish("publisher-6");
      expect(res.status).toBe(200);
      expect(res.text).toContain("<h1>Published</h1>");
      expect(res.text).toContain("Posted to Mastodon");
      expect(fail.mock.calls).toEqual([["publisher-6"], ["publisher-6"]]); //repo, then Mastodon
      expect(console.error).toHaveBeenCalledWith("Recording the last use of Mastodon failed");
    } finally {
      app.locals.settings = settings;
    }
  });

  it("records no Mastodon use when the post fails", async () => {
    connect({ "publisher-7": { connection, token: "token-7" } });
    app.locals.mastodonStore.markUsed = vi.fn(async () => {});
    mastodonClient(async () => {
      throw new Error("nope");
    });
    await publish("publisher-7");
    expect(app.locals.mastodonStore.markUsed).not.toHaveBeenCalled();
  });

  describe("with Bluesky", () => {
    const DID = "did:plc:abcdefghijklmnopqrstuvwx";
    let createRecord;

    // A client factory whose restore() hands back a session, or null when the grant is gone
    function connectBluesky({ session = true } = {}) {
      createRecord = vi.fn(async () =>
        Response.json({ uri: `at://${DID}/app.bsky.feed.post/3lpost`, cid: "c" }),
      );
      app.locals.blueskyStore = {
        getConnection: async () => ({ did: DID }),
        deleteConnection: vi.fn(async () => {}),
      };
      app.locals.blueskyClientFor = async () => ({
        restore: async () => {
          if (session) return { did: DID, fetchHandler: createRecord };
          const { TokenRevokedError } = require("@atproto/oauth-client-node");
          throw new TokenRevokedError(DID);
        },
      });
    }

    afterEach(() => {
      delete app.locals.blueskyStore;
      delete app.locals.blueskyClientFor;
    });

    it("posts to both networks and links both posts", async () => {
      connect({ "both-1": { connection, token: "token-b" } });
      const client = mastodonClient(async () => ({ url: "https://mastodon.example/@me/1" }));
      connectBluesky();

      const res = await publish("both-1");

      expect(res.status).toBe(200);
      expect(res.text).toContain("Posted to Mastodon");
      expect(res.text).toContain("Posted to Bluesky");
      expect(res.text).toContain(
        `href="https://bsky.app/profile/${encodeURIComponent(DID)}/post/3lpost"`,
      );
      expect(client.postStatus).toHaveBeenCalledOnce();
      expect(createRecord).toHaveBeenCalledOnce();
      const body = JSON.parse(createRecord.mock.calls[0][1].body);
      expect(body.record.text).toBe("A note");
    });

    it("shows a revoked connection as a failure that asks to reconnect", async () => {
      connectBluesky({ session: false });

      const res = await publish("both-2");

      expect(res.status).toBe(200);
      expect(res.text).toContain("<h1>Published</h1>");
      expect(res.text).toContain("post to Bluesky: Reconnect Bluesky on Settings");
      expect(app.locals.blueskyStore.deleteConnection).toHaveBeenCalledWith("both-2");
    });

    it("still posts to Mastodon when the Bluesky connection can't be loaded", async () => {
      connect({ "both-3": { connection, token: "token-c" } });
      mastodonClient(async () => ({ url: "https://mastodon.example/@me/1" }));
      connectBluesky();
      app.locals.blueskyStore.getConnection = async () => {
        throw new Error("database down");
      };

      const res = await publish("both-3");

      expect(res.text).toContain("Posted to Mastodon");
      expect(res.text).toContain("post to Bluesky: Could not load your connection");
      expect(res.text).not.toContain("database down");
    });

    describe("choosing where to share", () => {
      // The composer's form: the shareChoice mark and one share value per ticked box
      const send = (user, share, fields = {}) => {
        const body = new URLSearchParams({ title: "Hello", note: "A note", tags: "a", ...fields });
        body.append("shareChoice", "1");
        for (const network of share) body.append("share", network);
        return request(app).post("/").set("x-test-user", user).type("form").send(body.toString());
      };
      const boxes = (res) =>
        [...res.text.matchAll(/<input type="checkbox" name="share" value="(\w+)"( checked)?/g)].map(
          (m) => `${m[1]}${m[2] ? " checked" : ""}`,
        );

      let client;
      let restore;
      function connectBoth(user) {
        connect({ [user]: { connection, token: "token-m" } });
        client = mastodonClient(async () => ({ url: "https://mastodon.example/@me/1" }));
        connectBluesky();
        const clientFor = app.locals.blueskyClientFor;
        restore = vi.fn();
        app.locals.blueskyClientFor = async (...args) => {
          const bsky = await clientFor(...args);
          return { restore: (...a) => (restore(...a), bsky.restore(...a)) };
        };
      }

      it("shows a ticked box per connected network, and none without connections", async () => {
        connectBoth("choose-1");
        const both = await request(app).get("/").set("x-test-user", "choose-1");
        expect(boxes(both)).toEqual(["Mastodon checked", "Bluesky checked"]);
        expect(both.text).toContain("Share on Mastodon");
        expect(both.text).toContain("Share on Bluesky");

        app.locals.blueskyStore.getConnection = async () => null;
        const mastodonOnly = await request(app).get("/").set("x-test-user", "choose-1");
        expect(boxes(mastodonOnly)).toEqual(["Mastodon checked"]);

        app.locals.mastodonStore = noMastodon;
        const none = await request(app).get("/").set("x-test-user", "choose-1");
        expect(boxes(none)).toEqual([]);
        expect(none.text).not.toContain("shareChoice");
      });

      it("shares on every ticked network", async () => {
        connectBoth("choose-2");
        const res = await send("choose-2", ["Mastodon", "Bluesky"]);
        expect(res.text).toContain("Posted to Mastodon");
        expect(res.text).toContain("Posted to Bluesky");
        expect(client.postStatus).toHaveBeenCalledOnce();
        expect(createRecord).toHaveBeenCalledOnce();
      });

      it("leaves an unticked network alone, without reading its token", async () => {
        connectBoth("choose-3");
        const onlyMastodon = await send("choose-3", ["Mastodon"]);
        expect(onlyMastodon.text).toContain("Posted to Mastodon");
        expect(onlyMastodon.text).not.toContain("Bluesky");
        expect(restore).not.toHaveBeenCalled();
        expect(createRecord).not.toHaveBeenCalled();

        app.locals.mastodonStore.getToken.mockClear();
        const onlyBluesky = await send("choose-3", ["Bluesky"]);
        expect(onlyBluesky.text).toContain("Posted to Bluesky");
        expect(onlyBluesky.text).not.toContain("Mastodon");
        expect(app.locals.mastodonStore.getToken).not.toHaveBeenCalled();
        expect(client.postStatus).toHaveBeenCalledOnce(); // the first publish only
      });

      it("shares nowhere with no box ticked", async () => {
        connectBoth("choose-4");
        const res = await send("choose-4", []);
        expect(res.text).toContain("<h1>Published</h1>");
        expect(res.text).toContain("Committed to the blog repository");
        expect(res.text).not.toContain("Posted to");
        expect(res.text).not.toContain("post to");
        expect(app.locals.mastodonStore.getToken).not.toHaveBeenCalled();
        expect(restore).not.toHaveBeenCalled();
      });

      it("can't turn on a network the user hasn't connected", async () => {
        connectBoth("choose-5");
        const blueskyConnection = vi.fn(async () => null);
        app.locals.blueskyStore.getConnection = blueskyConnection;
        const res = await send("choose-5", ["Mastodon", "Bluesky", "Twitter"]);
        expect(res.text).toContain("Posted to Mastodon");
        expect(res.text).not.toContain("Bluesky");
        expect(res.text).not.toContain("Twitter");
        expect(blueskyConnection).toHaveBeenCalledOnce(); // the composer's check only
        expect(restore).not.toHaveBeenCalled();
      });

      it("keeps the ticked boxes when the composer renders again", async () => {
        connectBoth("choose-6");
        // No AI: Suggest asks to connect OpenRouter
        const suggested = await send("choose-6", ["Bluesky"], { action: "suggest" });
        expect(suggested.text).toContain("Connect OpenRouter");
        expect(boxes(suggested)).toEqual(["Mastodon", "Bluesky checked"]);

        const empty = await send("choose-6", ["Mastodon"], { note: "" });
        expect(boxes(empty)).toEqual(["Mastodon checked", "Bluesky"]);

        github.commitFiles.mockRejectedValueOnce(new Error("conflict"));
        const failed = await send("choose-6", [], {});
        expect(failed.text).toContain("Could not publish note");
        expect(boxes(failed)).toEqual(["Mastodon", "Bluesky"]);
        expect(client.postStatus).not.toHaveBeenCalled();
      });
    });
  });

  it("posts nothing for a user with no connection", async () => {
    connect({ someone: { connection, token: "t" } });
    const client = mastodonClient(async () => ({ id: "1" }));

    const res = await publish("publisher-2");

    expect(res.status).toBe(200);
    expect(res.text).toContain("Committed to the blog repository");
    expect(res.text).not.toContain("Posted to");
    expect(res.text).not.toContain("post to");
    expect(client.postStatus).not.toHaveBeenCalled();
  });
});

describe("composer network counters", () => {
  afterEach(() => {
    app.locals.mastodonStore = noMastodon;
    delete app.locals.blueskyStore;
    delete app.locals.blueskyClientFor;
  });

  const connectedTo = (ids) => ({
    getConnection: async (id) => (ids.includes(id) ? { instance: "https://m.example" } : null),
  });
  const counters = (res) => [...res.text.matchAll(/data-counter="(\w+)"/g)].map((m) => m[1]);

  it("shows a counter for each network the user connected", async () => {
    app.locals.mastodonStore = connectedTo(["both", "mastodon"]);
    app.locals.blueskyStore = connectedTo(["both", "bluesky"]);
    app.locals.blueskyClientFor = async () => ({});

    const get = (id) => request(app).get("/").set("x-test-user", id);
    const [both, mastodon, bluesky, none] = await Promise.all(
      ["both", "mastodon", "bluesky", "none"].map(get),
    );

    expect(counters(both)).toEqual(["Mastodon", "Bluesky"]);
    expect(both.text).toContain("Mastodon 0 / 450");
    expect(both.text).toContain("Bluesky 0 / 300");
    expect(counters(mastodon)).toEqual(["Mastodon"]);
    expect(counters(bluesky)).toEqual(["Bluesky"]);
    expect(none.status).toBe(200);
    expect(counters(none)).toEqual([]);
    expect(none.text).toContain("0 characters");
  });

  it("shows no Bluesky counter without a Bluesky client, or when the lookup fails", async () => {
    app.locals.blueskyStore = connectedTo(["someone"]);
    const noClient = await request(app).get("/").set("x-test-user", "someone");
    expect(counters(noClient)).toEqual([]);

    app.locals.blueskyClientFor = async () => ({});
    app.locals.blueskyStore = {
      getConnection: async () => {
        throw new Error("database down");
      },
    };
    const failed = await request(app).get("/").set("x-test-user", "someone");
    expect(failed.status).toBe(200);
    expect(counters(failed)).toEqual([]);
  });

  it("counts the note it renders back after a suggestion", async () => {
    app.locals.mastodonStore = connectedTo(["writer"]);
    const res = await request(app)
      .post("/")
      .set("x-test-user", "writer")
      .type("form")
      .send({ note: "x".repeat(451), title: "", tags: "", action: "suggest" });
    expect(res.text).toContain("Mastodon 451 / 450 · will be shortened");
  });
});

describe("GET /privacy", () => {
  it("is public: signed-out visitors get the page, not a redirect", async () => {
    const res = await request(app).get("/privacy");
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/html");
    expect(res.text).toContain("<title>Privacy · Homepost</title>");
    expect(res.text).toContain("<h2>What is stored</h2>");
    expect(res.text).toContain('href="https://github.com/christosgkoros/homepost/issues"');
    expect(res.text).toContain('<a href="/privacy">Privacy</a>');
    expect(res.text).not.toContain("topbar");
  });

  it("renders for signed-in users too", async () => {
    const res = await request(app).get("/privacy").set("x-test-user", "u1");
    expect(res.status).toBe(200);
    expect(res.text).toContain("<h2>Deleting your data</h2>");
  });
});

describe("CONTACT_EMAIL on /privacy and /terms", () => {
  const config = require("../config");
  const realContactEmail = config.contact_email;
  afterEach(() => {
    config.contact_email = realContactEmail;
  });

  for (const page of ["/privacy", "/terms"]) {
    it(`${page} links the contact email when it is set`, async () => {
      config.contact_email = "abuse@example.com";
      const res = await request(app).get(page);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<a href="mailto:abuse@example.com">abuse@example.com</a>');
      expect(res.text).not.toContain('href="https://github.com/christosgkoros/homepost/issues"');
    });

    it(`${page} links the repository's issues without it`, async () => {
      config.contact_email = "";
      const res = await request(app).get(page);
      expect(res.status).toBe(200);
      expect(res.text).toContain('href="https://github.com/christosgkoros/homepost/issues"');
      expect(res.text).not.toContain("mailto:");
    });
  }
});

describe("GET /terms", () => {
  const config = require("../config");
  const realContactEmail = config.contact_email;
  beforeEach(() => {
    config.contact_email = "abuse@example.com";
  });
  afterEach(() => {
    config.contact_email = realContactEmail;
  });

  it("is public: signed-out visitors get the page, not a redirect", async () => {
    const res = await request(app).get("/terms");
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/html");
    expect(res.text).toContain("<title>Terms of use · Homepost</title>");
    expect(res.text).toContain('href="mailto:abuse@example.com"');
    expect(res.text).toContain('<a href="/terms">Terms</a>');
    expect(res.text).not.toContain("topbar");
  });

  it("renders for signed-in users too, with the contact link", async () => {
    const res = await request(app).get("/terms").set("x-test-user", "u1");
    expect(res.status).toBe(200);
    expect(res.text).toContain("<h2>Reporting abuse</h2>");
    expect(res.text).toContain('href="mailto:abuse@example.com"');
  });
});

describe("GET /", () => {
  const config = require("../config");
  const realPublicUrl = config.public_url;
  afterEach(() => {
    config.public_url = realPublicUrl;
  });

  const LEDE = "Post from your phone to your own blog, then to Mastodon and Bluesky.";

  it("shows signed-out visitors the landing page", async () => {
    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<h1>${LEDE}</h1>`);
    expect(res.text).toContain('<body class="landing-page">');
    expect(res.text).toContain('href="/auth/github"');
    expect(res.text).toContain('<a class="link-button" href="/login">Sign in</a>');
    expect(res.text).toContain('<div class="hero-art" aria-hidden="true">');
    expect(res.text).toContain('href="#how-it-works"');
    expect(res.text).toContain("<code>content/2026/05/12/squeaky-gate-fixed.md</code>");
    expect(res.text).toContain('href="https://github.com/christosgkoros/homepost"');
    // The demo video, linked with each file's hash
    expect(res.text).toMatch(
      /<source src="\/videos\/demo\.mp4\?v=[0-9a-f]{12}" type="video\/mp4">/,
    );
    expect(res.text).toMatch(/poster="\/videos\/demo-poster\.jpg\?v=[0-9a-f]{12}"/);
    expect(res.text).not.toContain('name="note"');
  });

  it("still shows signed-in users the composer", async () => {
    const res = await request(app).get("/").set("x-test-user", "u1");
    expect(res.status).toBe(200);
    expect(res.text).toContain('name="note"');
    expect(res.text).not.toContain("How it works");
    expect(res.text).not.toContain("hero-art");
    expect(res.text).not.toContain('href="/login"');
  });

  it("still sends signed-out visitors of other pages to /login", async () => {
    const res = await request(app).get("/settings");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });

  it("renders the meta tags, with og:url only when PUBLIC_URL is set", async () => {
    config.public_url = "";
    const without = (await request(app).get("/")).text;
    expect(without).toContain("<title>Homepost</title>");
    const description = `${LEDE} Works with Hugo, Jekyll, Eleventy (Build Awesome), Hexo, Zola, Astro and other Markdown sites.`;
    expect(without).toContain(`<meta name="description" content="${description}">`);
    expect(without).toContain('<meta property="og:title" content="Homepost">');
    expect(without).toContain(`<meta property="og:description" content="${description}">`);
    expect(without).toContain('<meta property="og:type" content="website">');
    expect(without).toContain('<meta name="twitter:card" content="summary">');
    expect(without).not.toContain("og:url");
    expect(without).not.toContain('rel="canonical"');

    config.public_url = "https://homepost.site";
    const withUrl = (await request(app).get("/")).text;
    expect(withUrl).toContain('<meta property="og:url" content="https://homepost.site/">');
    expect(withUrl).toContain('<link rel="canonical" href="https://homepost.site/">');
  });
});

describe("canonical links on the public pages", () => {
  const config = require("../config");
  const realPublicUrl = config.public_url;
  afterEach(() => {
    config.public_url = realPublicUrl;
  });

  const canonicals = (html) => html.match(/<link rel="canonical"[^>]*>/g) || [];

  it.each(["/", "/privacy", "/terms", "/login"])("%s has one on PUBLIC_URL", async (path) => {
    config.public_url = "https://homepost.site";
    const res = await request(app).get(path).set("X-Forwarded-For", "198.51.100.200");
    expect(res.status).toBe(200);
    expect(canonicals(res.text)).toEqual([
      `<link rel="canonical" href="https://homepost.site${path}">`,
    ]);
  });

  it.each(["/", "/privacy", "/terms", "/login"])("%s has none without PUBLIC_URL", async (path) => {
    config.public_url = "";
    const res = await request(app).get(path).set("X-Forwarded-For", "198.51.100.201");
    expect(res.status).toBe(200);
    expect(canonicals(res.text)).toEqual([]);
  });
});
