import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { commitFiles, parseRepo } = require("./github");

describe("commitFiles", () => {
  const api = "https://api.github.com/repos/mona/blog";
  const target = {
    repo: "mona/blog",
    token: "ghs_repo-token",
    author: { name: "Mona", email: "42+mona@users.noreply.github.com" },
  };

  // A fake git data API. heads lists the branch head returned by each ref read in turn;
  // patchStatuses lists the status of each ref update in turn (200 when it runs out).
  function mockGitHub({ heads = ["h1"], patchStatuses = [], fail = {} } = {}) {
    let refReads = 0;
    let patches = 0;
    let blobs = 0;
    return vi.fn(async (url, options) => {
      const path = url.slice(api.length);
      const key = `${options.method} ${path.split("/").slice(0, 3).join("/")}`;
      if (fail[key]) return new Response("secret details ghs_repo-token", { status: fail[key] });
      if (options.method === "GET" && path === "") return Response.json({ default_branch: "main" });
      if (options.method === "GET" && path.startsWith("/git/ref/")) {
        const sha = heads[Math.min(refReads++, heads.length - 1)];
        return Response.json({ object: { sha } });
      }
      if (options.method === "GET" && path.startsWith("/git/commits/")) {
        return Response.json({ tree: { sha: `tree-of-${path.split("/").pop()}` } });
      }
      if (path === "/git/blobs") return Response.json({ sha: `b${++blobs}` });
      if (path === "/git/trees") return Response.json({ sha: "t-new" });
      if (path === "/git/commits") return Response.json({ sha: "c-new" });
      if (options.method === "PATCH") {
        const status = patchStatuses[patches++] ?? 200;
        return status === 200
          ? Response.json({ object: { sha: "c-new" } })
          : new Response("{}", { status });
      }
      throw new Error(`unexpected ${options.method} ${url}`);
    });
  }

  const calls = (fetch, method, path) =>
    fetch.mock.calls.filter(([url, o]) => o.method === method && url === `${api}${path}`);
  const bodies = (fetch, method, path) =>
    calls(fetch, method, path).map(([, o]) => JSON.parse(o.body));

  it("commits several files, including a binary one, in one commit on the default branch", async () => {
    const fetch = mockGitHub();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    const files = [
      { path: "content/notes/a/index.md", content: "hi ✓" },
      { path: "content/notes/a/photo.png", content: png },
    ];
    await expect(commitFiles(files, "A", target, fetch)).resolves.toEqual({ sha: "c-new" });

    expect(
      fetch.mock.calls.every(([, o]) => o.headers.Authorization === "Bearer ghs_repo-token"),
    ).toBe(true);
    expect(fetch.mock.calls.every(([, o]) => o.redirect === "error")).toBe(true);
    expect(calls(fetch, "GET", "")).toHaveLength(1);
    expect(calls(fetch, "GET", "/git/ref/heads/main")).toHaveLength(1);
    expect(bodies(fetch, "POST", "/git/blobs")).toEqual([
      { content: Buffer.from("hi ✓").toString("base64"), encoding: "base64" },
      { content: png.toString("base64"), encoding: "base64" },
    ]);
    expect(bodies(fetch, "POST", "/git/trees")).toEqual([
      {
        base_tree: "tree-of-h1",
        tree: [
          { path: "content/notes/a/index.md", mode: "100644", type: "blob", sha: "b1" },
          { path: "content/notes/a/photo.png", mode: "100644", type: "blob", sha: "b2" },
        ],
      },
    ]);
    expect(bodies(fetch, "POST", "/git/commits")).toEqual([
      { message: "A", tree: "t-new", parents: ["h1"], author: target.author },
    ]);
    expect(bodies(fetch, "PATCH", "/git/refs/heads/main")).toEqual([
      { sha: "c-new", force: false },
    ]);
  });

  it("commits to the given branch without looking up the default one", async () => {
    const fetch = mockGitHub();
    await commitFiles(
      [{ path: "a.md", content: "x" }],
      "A",
      { ...target, branch: "release/v2" },
      fetch,
    );
    expect(calls(fetch, "GET", "")).toHaveLength(0);
    expect(calls(fetch, "GET", "/git/ref/heads/release/v2")).toHaveLength(1);
    expect(calls(fetch, "PATCH", "/git/refs/heads/release/v2")).toHaveLength(1);
  });

  it("leaves the author out when none is given", async () => {
    const fetch = mockGitHub();
    await commitFiles(
      [{ path: "a.md", content: "x" }],
      "A",
      { ...target, author: undefined },
      fetch,
    );
    expect(bodies(fetch, "POST", "/git/commits")[0]).not.toHaveProperty("author");
  });

  it.each([422, 409])(
    "retries once from the new head when the ref update gets %i",
    async (status) => {
      const fetch = mockGitHub({ heads: ["h1", "h2"], patchStatuses: [status] });
      await expect(
        commitFiles([{ path: "a.md", content: "x" }], "A", target, fetch),
      ).resolves.toEqual({
        sha: "c-new",
      });
      expect(calls(fetch, "POST", "/git/blobs")).toHaveLength(1);
      expect(bodies(fetch, "POST", "/git/trees").map((b) => b.base_tree)).toEqual([
        "tree-of-h1",
        "tree-of-h2",
      ]);
      expect(bodies(fetch, "POST", "/git/commits").map((b) => b.parents)).toEqual([["h1"], ["h2"]]);
      expect(calls(fetch, "PATCH", "/git/refs/heads/main")).toHaveLength(2);
    },
  );

  it("gives up when the retry loses the race too", async () => {
    const fetch = mockGitHub({ heads: ["h1", "h2", "h3"], patchStatuses: [422, 422] });
    await expect(commitFiles([{ path: "a.md", content: "x" }], "A", target, fetch)).rejects.toThrow(
      /^GitHub PATCH ref failed: 422$/,
    );
    expect(calls(fetch, "PATCH", "/git/refs/heads/main")).toHaveLength(2);
  });

  it("does not retry other ref update failures", async () => {
    const fetch = mockGitHub({ patchStatuses: [403] });
    await expect(commitFiles([{ path: "a.md", content: "x" }], "A", target, fetch)).rejects.toThrow(
      /^GitHub PATCH ref failed: 403$/,
    );
    expect(calls(fetch, "PATCH", "/git/refs/heads/main")).toHaveLength(1);
  });

  it.each([
    ["GET ", "GET repo", 404],
    ["POST /git/blobs", "POST blob", 403],
    ["GET /git/ref", "GET ref", 404],
    ["GET /git/commits", "GET commit", 500],
    ["POST /git/trees", "POST tree", 422],
    ["POST /git/commits", "POST commit", 422],
  ])("reports a failed %s with the status only", async (key, label, status) => {
    const fetch = mockGitHub({ fail: { [key]: status } });
    const error = await commitFiles([{ path: "a.md", content: "x" }], "A", target, fetch).catch(
      (e) => e,
    );
    expect(error.message).toBe(`GitHub ${label} failed: ${status}`);
    expect(error.message).not.toMatch(/secret|ghs_/);
    expect(calls(fetch, "PATCH", "/git/refs/heads/main")).toHaveLength(0);
  });
});

describe("parseRepo", () => {
  it.each([
    ["owner/repo"],
    ["owner/repo.git"],
    ["owner/repo/"],
    ["https://github.com/owner/repo"],
    ["https://github.com/owner/repo/"],
    ["https://github.com/owner/repo.git"],
    ["http://github.com/owner/repo"],
    ["github.com/owner/repo"],
    ["  owner/repo  "],
  ])("turns %j into owner/repo", (input) => {
    expect(parseRepo(input)).toBe("owner/repo");
  });

  it("returns an empty string when no repo is set", () => {
    expect(parseRepo(undefined)).toBe("");
    expect(parseRepo("")).toBe("");
  });
});
