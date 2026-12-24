import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { postEverywhere, userTargets, mastodonTarget, PostError } = require("./social");
const { createMastodonClient } = require("./mastodon");

const note = { title: "Hello world", note: "A note", date: new Date(2026, 11, 22) };
const LINK = "https://blog.example/notes/2026/12/22/hello-world/";
const ACCOUNT = { id: "1", username: "me", email: "me@example.com" };
const INSTANCE = "https://mastodon.example";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function logged(...spies) {
  return spies.flatMap((spy) => spy.mock.calls.map((args) => args.join(" "))).join("\n");
}

// The real util/mastodon.js client over a fake fetch, so the whole path up to the network is real
function mastodon(fetch, token = "secret-token", scopes) {
  const client = createMastodonClient({ fetch });
  return mastodonTarget({ instance: INSTANCE, getToken: async () => token, client, scopes });
}

// A fake instance answering by "METHOD /path"; a route is a response or a function returning one
function routedFetch(routes) {
  return vi.fn(async (url, options) => {
    const key = `${options.method} ${new URL(url).pathname}`;
    const route = routes[key];
    if (!route) return json({}, 404);
    return typeof route === "function" ? route(options) : route.clone();
  });
}

const photo = (alt, type = "image/png", size = 3) => ({
  bytes: Buffer.alloc(size, 1),
  type,
  alt,
});

const formOf = (options) =>
  new Request("https://x.invalid/", {
    method: "POST",
    headers: { "content-type": options.headers["content-type"] },
    body: options.body,
  }).formData();

let log;
let error;

beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("mastodonTarget", () => {
  it("posts the note and its link to the user's instance with their token", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        json({ id: "8", url: "https://mastodon.example/@me/8", account: ACCOUNT }),
      );

    expect(await mastodon(fetch).post(note, LINK)).toBe("https://mastodon.example/@me/8");

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://mastodon.example/api/v1/statuses");
    expect(options.method).toBe("POST");
    expect(options.headers.authorization).toBe("Bearer secret-token");
    expect(new URLSearchParams(options.body).get("status")).toBe(`A note\n\n${LINK}`);
  });

  it("goes through the given client, never the global fetch", async () => {
    const globalFetch = vi.spyOn(globalThis, "fetch");
    const fetch = vi.fn().mockResolvedValue(json({ id: "9" }));

    await mastodon(fetch).post(note, LINK);

    expect(fetch).toHaveBeenCalledOnce();
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("posts only the note when there is no link", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ id: "9" }));

    await mastodon(fetch).post(note, "");

    expect(new URLSearchParams(fetch.mock.calls[0][1].body).get("status")).toBe("A note");
  });

  it("posts the note without its photo references", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ id: "9" }));

    await mastodon(fetch).post({ ...note, note: "A note\n\n![cat](photo:1)\n\nMore." }, LINK);

    expect(new URLSearchParams(fetch.mock.calls[0][1].body).get("status")).toBe(
      `A note\n\nMore.\n\n${LINK}`,
    );
  });

  it("shortens long notes", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ id: "9" }));

    await mastodon(fetch).post({ ...note, note: "x".repeat(600) }, "");

    expect(new URLSearchParams(fetch.mock.calls[0][1].body).get("status")).toBe(
      `${"x".repeat(447)}...`,
    );
  });

  it("throws only the HTTP status when Mastodon rejects the post", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ error: "The access token is invalid" }, 401));

    const rejection = mastodon(fetch).post(note, LINK);
    await expect(rejection).rejects.toThrow(PostError);
    await expect(rejection).rejects.toThrow(/^HTTP 401$/);
  });

  it("fails without calling the instance when no token is stored", async () => {
    const fetch = vi.fn();

    await expect(mastodon(fetch, null).post(note, LINK)).rejects.toThrow(PostError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("mastodonTarget with photos", () => {
  const WITH_MEDIA = "write:statuses write:media";
  const STATUS = json({ id: "8", url: `${INSTANCE}/@me/8` });
  const instanceInfo = (media = {}, statuses = {}) =>
    json({ configuration: { media_attachments: media, statuses } });
  const statusForm = (fetch) => {
    const call = fetch.mock.calls.find(([url]) => url.endsWith("/api/v1/statuses"));
    return new URLSearchParams(call[1].body);
  };
  const uploads = (fetch) =>
    fetch.mock.calls.filter(([url, o]) => o.method === "POST" && url.endsWith("/api/v2/media"));

  it("uploads up to 4 photos with their alt text and attaches them in order", async () => {
    let next = 0;
    const fetch = routedFetch({
      "GET /api/v2/instance": instanceInfo(),
      "POST /api/v2/media": () => {
        next += 1;
        return json({ id: `m${next}`, url: `${INSTANCE}/m/${next}.png` });
      },
      "POST /api/v1/statuses": STATUS,
    });
    const photos = ["one", "two", "three", "four", "five"].map((alt) => photo(alt));

    const result = await mastodon(fetch, "secret-token", WITH_MEDIA).post(note, LINK, { photos });

    expect(result).toEqual({
      url: `${INSTANCE}/@me/8`,
      notes: ["Left out 1 photo: Mastodon takes 4"],
    });
    const sent = uploads(fetch);
    expect(sent).toHaveLength(4);
    const descriptions = await Promise.all(
      sent.map(async ([, o]) => (await formOf(o)).get("description")),
    );
    expect(descriptions).toEqual(["one", "two", "three", "four"]);
    expect(sent[0][1].headers.authorization).toBe("Bearer secret-token");
    expect(statusForm(fetch).getAll("media_ids[]")).toEqual(["m1", "m2", "m3", "m4"]);
    expect(statusForm(fetch).get("status")).toBe(`A note\n\n${LINK}`);
  });

  it("waits while Mastodon processes an upload (202) before posting", async () => {
    let polls = 0;
    const fetch = routedFetch({
      "GET /api/v2/instance": instanceInfo(),
      "POST /api/v2/media": json({ id: "m1", url: null }, 202),
      "GET /api/v1/media/m1": () =>
        ++polls < 2 ? json({ id: "m1", url: null }, 202) : json({ id: "m1", url: "u" }),
      "POST /api/v1/statuses": STATUS,
    });

    const url = await mastodon(fetch, "t", WITH_MEDIA).post(note, LINK, { photos: [photo("A")] });

    expect(url).toBe(`${INSTANCE}/@me/8`);
    expect(polls).toBe(2);
    expect(statusForm(fetch).getAll("media_ids[]")).toEqual(["m1"]);
  });

  it("shares the text without photos when an upload fails, and says so", async () => {
    const fetch = routedFetch({
      "GET /api/v2/instance": instanceInfo(),
      "POST /api/v2/media": json({ error: "secret detail" }, 500),
      "POST /api/v1/statuses": STATUS,
    });

    const result = await mastodon(fetch, "secret-token", WITH_MEDIA).post(note, LINK, {
      photos: [photo("A"), photo("B")],
    });

    expect(result).toEqual({
      url: `${INSTANCE}/@me/8`,
      notes: ["Shared without photos: an upload failed or timed out"],
    });
    expect(statusForm(fetch).getAll("media_ids[]")).toEqual([]);
    expect(logged(error)).toBe(
      "Mastodon photo upload failed: Mastodon media upload failed: HTTP 500",
    );
    expect(logged(error)).not.toContain("secret");
  });

  it("shares the text without photos when processing outlasts the upload time limit", async () => {
    vi.useFakeTimers();
    const fetch = routedFetch({
      "GET /api/v2/instance": instanceInfo(),
      "POST /api/v2/media": json({ id: "m1", url: null }, 202),
      "GET /api/v1/media/m1": json({ id: "m1", url: null }, 202),
      "POST /api/v1/statuses": STATUS,
    });

    const pending = postEverywhere(note, LINK, [mastodon(fetch, "t", WITH_MEDIA)], {
      photos: [photo("A")],
    });
    await vi.advanceTimersByTimeAsync(13000);

    expect(await pending).toEqual([
      {
        network: "Mastodon",
        ok: true,
        url: `${INSTANCE}/@me/8`,
        notes: ["Shared without photos: an upload failed or timed out"],
      },
    ]);
    expect(statusForm(fetch).getAll("media_ids[]")).toEqual([]);
  });

  it("leaves out photos over the instance's size limit", async () => {
    const fetch = routedFetch({
      "GET /api/v2/instance": instanceInfo({ image_size_limit: 2 * 1024 * 1024 }),
      "POST /api/v2/media": json({ id: "m1", url: "u" }),
      "POST /api/v1/statuses": STATUS,
    });
    const photos = [photo("big", "image/png", 3 * 1024 * 1024), photo("ok", "image/jpeg")];

    const result = await mastodon(fetch, "t", WITH_MEDIA).post(note, LINK, { photos });

    expect(result.notes).toEqual(["Left out 1 photo over Mastodon's 2 MB limit"]);
    expect(uploads(fetch)).toHaveLength(1);
    expect(statusForm(fetch).getAll("media_ids[]")).toEqual(["m1"]);
  });

  it("keeps an old connection without write:media text-only, asking to reconnect", async () => {
    const fetch = routedFetch({ "POST /api/v1/statuses": STATUS });

    const result = await mastodon(fetch, "t", "write:statuses profile").post(note, LINK, {
      photos: [photo("A")],
    });

    expect(result).toEqual({
      url: `${INSTANCE}/@me/8`,
      notes: ["Reconnect Mastodon to share photos"],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("userTargets", () => {
  const client = { postStatus: vi.fn(async () => ({ id: "1", url: "https://m.example/@me/1" })) };

  it("has Mastodon on the user's instance when they have connected it", async () => {
    const store = {
      getConnection: vi.fn(async () => ({
        instance: "https://m.example",
        handle: "@me@m.example",
      })),
      getToken: vi.fn(async () => "user-token"),
    };

    const targets = await userTargets("7", { store, client });

    expect(targets.map((t) => t.network)).toEqual(["Mastodon"]);
    expect(store.getConnection).toHaveBeenCalledWith("7");
    expect(await targets[0].post(note, LINK)).toBe("https://m.example/@me/1");
    expect(store.getToken).toHaveBeenCalledWith("7");
    expect(client.postStatus).toHaveBeenCalledWith(
      "https://m.example",
      "user-token",
      `A note\n\n${LINK}`,
      { mediaIds: [] },
    );
  });

  it("uses the connection's scopes to decide whether photos can be shared", async () => {
    const photoClient = {
      postStatus: vi.fn(async () => ({ id: "1", url: "https://m.example/@me/1" })),
      mediaLimits: vi.fn(async () => ({ imageSizeLimit: 1000, maxAttachments: 4 })),
      uploadMedia: vi.fn(async () => "m1"),
    };
    const post = async (scopes) => {
      const store = {
        getConnection: async () => ({ instance: "https://m.example", handle: "", scopes }),
        getToken: async () => "user-token",
      };
      const [target] = await userTargets("7", { store, client: photoClient });
      return target.post(note, LINK, { photos: [photo("A cat")] });
    };

    expect(await post("write:statuses write:media")).toBe("https://m.example/@me/1");
    expect(photoClient.postStatus.mock.lastCall[3]).toEqual({ mediaIds: ["m1"] });
    expect((await post("write:statuses")).notes).toEqual(["Reconnect Mastodon to share photos"]);
    expect(photoClient.postStatus.mock.lastCall[3]).toEqual({ mediaIds: [] });
    expect(photoClient.uploadMedia).toHaveBeenCalledOnce();
  });

  it("is empty when the user hasn't connected Mastodon", async () => {
    const store = { getConnection: async () => null, getToken: vi.fn() };

    expect(await userTargets("7", { store, client })).toEqual([]);
    expect(store.getToken).not.toHaveBeenCalled();
  });
});

describe("postEverywhere", () => {
  const target = (network, post) => ({ network, post: vi.fn(post) });

  it("returns one result per network when all succeed", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(json({ id: "1", url: "https://mastodon.example/@me/1" }));
    const other = target("Other", async () => "https://other.example/p/2");

    const results = await postEverywhere(note, LINK, [mastodon(fetch), other]);

    expect(results).toEqual([
      { network: "Mastodon", ok: true, url: "https://mastodon.example/@me/1" },
      { network: "Other", ok: true, url: "https://other.example/p/2" },
    ]);
    expect(other.post).toHaveBeenCalledWith(note, LINK, expect.anything());
  });

  it("reports a failure without hiding the other networks", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(json({ error: "invalid token secret-token", account: ACCOUNT }, 401));
    const other = target("Other", async () => "https://other.example/p/2");

    const results = await postEverywhere(note, LINK, [mastodon(fetch), other]);

    expect(results).toEqual([
      { network: "Mastodon", ok: false, error: "HTTP 401" },
      { network: "Other", ok: true, url: "https://other.example/p/2" },
    ]);
    expect(logged(error)).toBe("Mastodon post failed: HTTP 401");
  });

  it("gives a fixed message when the instance can't be reached", async () => {
    const fetch = vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { code: "blocked" }));

    const results = await postEverywhere(note, LINK, [mastodon(fetch)]);

    expect(results).toEqual([
      { network: "Mastodon", ok: false, error: "Could not reach the server" },
    ]);
  });

  it("times out a slow network without blocking the others", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => new Promise(() => {})); // never answers
    const other = target("Other", async () => "https://other.example/p/2");

    const pending = postEverywhere(note, LINK, [mastodon(fetch), other], { timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    const results = await pending;

    expect(results).toEqual([
      { network: "Mastodon", ok: false, error: "Timed out" },
      { network: "Other", ok: true, url: "https://other.example/p/2" },
    ]);
  });

  it("hands the photos to every network and keeps a network's notes", async () => {
    const photos = [{ bytes: Buffer.from("img"), type: "image/png", alt: "A cat" }];
    const fetch = vi
      .fn()
      .mockResolvedValue(json({ id: "1", url: "https://mastodon.example/@me/1" }));
    const other = target("Other", async () => ({
      url: "https://other.example/p/2",
      notes: ["Left out 1 photo"],
    }));

    const results = await postEverywhere(note, LINK, [mastodon(fetch), other], { photos });

    expect(other.post).toHaveBeenCalledWith(note, LINK, expect.objectContaining({ photos }));
    expect(results).toEqual([
      {
        network: "Mastodon",
        ok: true,
        url: "https://mastodon.example/@me/1",
        notes: ["Reconnect Mastodon to share photos"],
      },
      { network: "Other", ok: true, url: "https://other.example/p/2", notes: ["Left out 1 photo"] },
    ]);
    // A connection without write:media stays text-only: one status, no media upload
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toMatch(/\/api\/v1\/statuses$/);
  });

  it("gives photo posts longer before timing out", async () => {
    vi.useFakeTimers();
    const slow = target(
      "Slow",
      () => new Promise((resolve) => setTimeout(() => resolve(LINK), 8000)),
    );
    const photos = [{ bytes: Buffer.from("img"), type: "image/png", alt: "" }];

    const pending = postEverywhere(note, LINK, [slow], { photos });
    await vi.advanceTimersByTimeAsync(8000);

    expect(await pending).toEqual([{ network: "Slow", ok: true, url: LINK }]);
  });

  it("returns nothing when no network is connected", async () => {
    expect(await postEverywhere(note, LINK, [])).toEqual([]);
  });

  it("hides unexpected error messages and non-https URLs", async () => {
    const results = await postEverywhere(note, LINK, [
      target("Leaky", async () => {
        throw new Error("Bearer secret-token rejected: {account}");
      }),
      target("Odd", async () => "javascript:alert(1)"),
    ]);

    expect(results).toEqual([
      { network: "Leaky", ok: false, error: "Could not reach the server" },
      { network: "Odd", ok: true, url: undefined },
    ]);
  });

  it("never logs tokens or response bodies", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json({ id: "7", url: "https://mastodon.example/@me/7", account: ACCOUNT }),
      )
      .mockResolvedValueOnce(json({ error: "bad", account: ACCOUNT }, 500));

    await postEverywhere(note, LINK, [mastodon(fetch)]);
    await postEverywhere(note, LINK, [mastodon(fetch)]);

    const output = logged(log, error);
    expect(output).toBe("Posted to Mastodon\nMastodon post failed: HTTP 500");
    expect(output).not.toContain("secret-token");
    expect(output).not.toContain("me@example.com");
  });
});
