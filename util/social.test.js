import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Load the CommonJS modules with Node's require so they share one config object
const require = createRequire(import.meta.url);
const config = require("../config");
const post = require("./social");

const note = { title: "Hello world", note: "A note", date: new Date(2026, 11, 22) };
const ACCOUNT = { id: "1", username: "me", email: "me@example.com" };

function logged(spy) {
  return spy.mock.calls.map((args) => args.join(" ")).join("\n");
}

describe("postToMastodon logging", () => {
  let log;
  let error;

  beforeEach(() => {
    config.mastodon_host = "https://mastodon.example";
    config.mastodon_token = "secret-token";
    config.hugo_host = "https://blog.example";
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("logs only the status id and HTTP status on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ id: "113", account: ACCOUNT, content: "<p>A note</p>" }), {
          status: 200,
        }),
      ),
    );

    await post(note);

    expect(log).toHaveBeenCalledTimes(1);
    expect(logged(log)).toBe("Posted to Mastodon: status 113 (HTTP 200)");
    expect(error).not.toHaveBeenCalled();
  });

  it("logs only the status code when Mastodon rejects the post", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "The access token is invalid", account: ACCOUNT }), {
          status: 401,
        }),
      ),
    );

    await post(note);

    expect(logged(error)).toBe("Mastodon post failed: HTTP 401");
    expect(log).not.toHaveBeenCalled();
  });

  it("logs a short error when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

    await post(note);

    expect(logged(error)).toBe("Mastodon post failed: fetch failed");
  });

  it("never logs the token or the account details", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ id: "7", account: ACCOUNT }), { status: 200 }),
        ),
    );

    await post(note);

    const output = logged(log) + logged(error);
    expect(output).not.toContain("secret-token");
    expect(output).not.toContain("me@example.com");
  });

  it("still sends the note and its link with the bearer token", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "8" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);

    await post(note, "https://blog.example/notes/2026/12/22/hello-world/");

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://mastodon.example/api/v1/statuses");
    expect(options.headers.Authorization).toBe("Bearer secret-token");
    expect(options.body.get("status")).toBe(
      "A note\n\nhttps://blog.example/notes/2026/12/22/hello-world/",
    );
  });

  it("posts just the note when there is no link", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: "9" }));
    vi.stubGlobal("fetch", fetch);

    await post(note, "");

    expect(fetch.mock.calls[0][1].body.get("status")).toBe("A note");
  });
});
