import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { postEverywhere, configuredTargets, mastodonTarget, PostError } = require("./social");

const note = { title: "Hello world", note: "A note", date: new Date(2026, 11, 22) };
const LINK = "https://blog.example/notes/2026/12/22/hello-world/";
const ACCOUNT = { id: "1", username: "me", email: "me@example.com" };
const mastodon = () => mastodonTarget({ host: "https://mastodon.example", token: "secret-token" });

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function logged(...spies) {
  return spies.flatMap((spy) => spy.mock.calls.map((args) => args.join(" "))).join("\n");
}

let log;
let error;

beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("mastodonTarget", () => {
  it("sends the note and its link with the bearer token and returns the status URL", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        json({ id: "8", url: "https://mastodon.example/@me/8", account: ACCOUNT }),
      );
    vi.stubGlobal("fetch", fetch);

    expect(await mastodon().post(note, LINK)).toBe("https://mastodon.example/@me/8");

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://mastodon.example/api/v1/statuses");
    expect(options.headers.Authorization).toBe("Bearer secret-token");
    expect(options.body.get("status")).toBe(`A note\n\n${LINK}`);
  });

  it("posts only the note when there is no link", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ id: "9" }));
    vi.stubGlobal("fetch", fetch);

    await mastodon().post(note, "");

    expect(fetch.mock.calls[0][1].body.get("status")).toBe("A note");
  });

  it("shortens long notes", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ id: "9" }));
    vi.stubGlobal("fetch", fetch);

    await mastodon().post({ ...note, note: "x".repeat(600) }, "");

    expect(fetch.mock.calls[0][1].body.get("status")).toBe(`${"x".repeat(447)}...`);
  });

  it("throws only the HTTP status when Mastodon rejects the post", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json({ error: "The access token is invalid" }, 401)),
    );

    const rejection = mastodon().post(note, LINK);
    await expect(rejection).rejects.toThrow(PostError);
    await expect(rejection).rejects.toThrow(/^HTTP 401$/);
  });
});

describe("configuredTargets", () => {
  it("has Mastodon when its host and token are set", () => {
    const targets = configuredTargets({ mastodon_host: "https://m.example", mastodon_token: "t" });
    expect(targets.map((t) => t.network)).toEqual(["Mastodon"]);
  });

  it("is empty when Mastodon isn't configured", () => {
    expect(configuredTargets({ mastodon_host: "https://m.example" })).toEqual([]);
    expect(configuredTargets({})).toEqual([]);
  });
});

describe("postEverywhere", () => {
  const target = (network, post) => ({ network, post: vi.fn(post) });

  it("returns one result per network when all succeed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json({ id: "1", url: "https://mastodon.example/@me/1" })),
    );
    const other = target("Other", async () => "https://other.example/p/2");

    const results = await postEverywhere(note, LINK, [mastodon(), other]);

    expect(results).toEqual([
      { network: "Mastodon", ok: true, url: "https://mastodon.example/@me/1" },
      { network: "Other", ok: true, url: "https://other.example/p/2" },
    ]);
    expect(other.post).toHaveBeenCalledWith(note, LINK, expect.anything());
  });

  it("reports a failure without hiding the other networks", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(json({ error: "invalid token secret-token", account: ACCOUNT }, 401)),
    );
    const other = target("Other", async () => "https://other.example/p/2");

    const results = await postEverywhere(note, LINK, [mastodon(), other]);

    expect(results).toEqual([
      { network: "Mastodon", ok: false, error: "HTTP 401" },
      { network: "Other", ok: true, url: "https://other.example/p/2" },
    ]);
    expect(logged(error)).toBe("Mastodon post failed: HTTP 401");
  });

  it("times out a slow network without blocking the others", async () => {
    vi.useFakeTimers();
    let signal;
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        signal = options.signal;
        return new Promise(() => {}); // never answers
      }),
    );
    const other = target("Other", async () => "https://other.example/p/2");

    const pending = postEverywhere(note, LINK, [mastodon(), other], { timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    const results = await pending;

    expect(results).toEqual([
      { network: "Mastodon", ok: false, error: "Timed out" },
      { network: "Other", ok: true, url: "https://other.example/p/2" },
    ]);
    expect(signal.aborted).toBe(true);
  });

  it("returns nothing when no network is configured", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    expect(await postEverywhere(note, LINK, [])).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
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
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          json({ id: "7", url: "https://mastodon.example/@me/7", account: ACCOUNT }),
        )
        .mockResolvedValueOnce(json({ error: "bad", account: ACCOUNT }, 500)),
    );

    await postEverywhere(note, LINK, [mastodon()]);
    await postEverywhere(note, LINK, [mastodon()]);

    const output = logged(log, error);
    expect(output).toBe("Posted to Mastodon\nMastodon post failed: HTTP 500");
    expect(output).not.toContain("secret-token");
    expect(output).not.toContain("me@example.com");
  });
});
