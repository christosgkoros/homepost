import { createRequire } from "node:module";
import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createAppJwt, createGitHubApp } = require("./githubApp");

// A throwaway key; the real App key never appears in tests
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString());

describe("createAppJwt", () => {
  it("signs an RS256 JWT for the App that GitHub's clock window accepts", () => {
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const jwt = createAppJwt({ appId: 123, privateKey, now });
    const [header, payload, signature] = jwt.split(".");

    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decode(payload)).toEqual({ iat: now / 1000 - 60, exp: now / 1000 + 480, iss: "123" });
    const valid = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    );
    expect(valid).toBe(true);
  });

  it("says which env vars are missing", () => {
    expect(() => createAppJwt({ appId: "", privateKey })).toThrow("GITHUB_APP_ID");
  });
});

function mockGitHub({ expiresIn = 60 * 60 * 1000, now }) {
  let n = 0;
  return vi.fn(async (url, options) => {
    if (url.endsWith("/access_tokens")) {
      return Response.json({
        token: `ghs_${++n}`,
        expires_at: new Date(now() + expiresIn).toISOString(),
      });
    }
    if (url.endsWith("/installation/repositories?per_page=100&page=1")) {
      return Response.json({ repositories: [{ id: 7, full_name: "mona/blog", private: true }] });
    }
    if (url === "https://api.github.com/app/installations/99") {
      return Response.json({
        id: 99,
        account: { id: 42, login: "mona", type: "User" },
        permissions: { contents: "write", metadata: "read" },
        repository_selection: "all",
      });
    }
    return new Response("nope", { status: options.method === "POST" ? 422 : 404 });
  });
}

describe("createGitHubApp", () => {
  it("mints a contents:write token restricted to the one repo, signed by the App", async () => {
    let clock = Date.now();
    const now = () => clock;
    const fetch = mockGitHub({ now });
    const app = createGitHubApp({ appId: 1, privateKey, fetch, now });

    expect(await app.repoToken({ installationId: "99", repoId: "7" })).toBe("ghs_1");

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://api.github.com/app/installations/99/access_tokens");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual({
      repository_ids: [7],
      permissions: { contents: "write" },
    });
    const jwt = options.headers.Authorization.replace("Bearer ", "");
    expect(decode(jwt.split(".")[1]).iss).toBe("1");
    expect(options.redirect).toBe("error");
  });

  it("reuses the token until five minutes before it expires", async () => {
    let clock = Date.now();
    const now = () => clock;
    const fetch = mockGitHub({ now });
    const app = createGitHubApp({ appId: 1, privateKey, fetch, now });
    const target = { installationId: "99", repoId: "7" };

    expect(await app.repoToken(target)).toBe("ghs_1");
    clock += 54 * 60 * 1000;
    expect(await app.repoToken(target)).toBe("ghs_1");
    clock += 2 * 60 * 1000; //4 minutes left
    expect(await app.repoToken(target)).toBe("ghs_2");
    // Another repo gets its own token
    expect(await app.repoToken({ installationId: "99", repoId: "8" })).toBe("ghs_3");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  describe("repoIsPublic", () => {
    // GitHub answering GET /repos/mona/blog with repo, or with status when it is a number
    function repoApi(repo) {
      return vi.fn(async (url) => {
        if (url.endsWith("/access_tokens")) {
          return Response.json({
            token: "ghs_write",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          });
        }
        if (url === "https://api.github.com/repos/mona/blog") {
          return typeof repo === "number"
            ? new Response("secret body", { status: repo })
            : Response.json(repo);
        }
        return new Response("nope", { status: 404 });
      });
    }
    const target = { installationId: "99", repoId: "7", repoFullName: "mona/blog" };

    it("reads the repo with its cached token and says a public repo is public", async () => {
      const fetch = repoApi({ id: 7, private: false, visibility: "public" });
      const app = createGitHubApp({ appId: 1, privateKey, fetch });

      expect(await app.repoIsPublic(target)).toBe(true);
      const [url, options] = fetch.mock.calls[1];
      expect(url).toBe("https://api.github.com/repos/mona/blog");
      expect(options.headers.Authorization).toBe("Bearer ghs_write");
      expect(options.redirect).toBe("error");
    });

    it("says private and internal repos aren't public", async () => {
      const privateApp = createGitHubApp({
        appId: 1,
        privateKey,
        fetch: repoApi({ private: true, visibility: "private" }),
      });
      expect(await privateApp.repoIsPublic(target)).toBe(false);
      const internalApp = createGitHubApp({
        appId: 1,
        privateKey,
        fetch: repoApi({ private: true, visibility: "internal" }),
      });
      expect(await internalApp.repoIsPublic(target)).toBe(false);
      const unclear = createGitHubApp({ appId: 1, privateKey, fetch: repoApi({}) });
      expect(await unclear.repoIsPublic(target)).toBe(false);
    });

    it("remembers the answer for ten minutes", async () => {
      let clock = Date.now();
      const now = () => clock;
      const fetch = repoApi({ private: false, visibility: "public" });
      const app = createGitHubApp({ appId: 1, privateKey, fetch, now });

      await app.repoIsPublic(target);
      clock += 9 * 60 * 1000;
      await app.repoIsPublic(target);
      const repoCalls = () => fetch.mock.calls.filter(([url]) => url.endsWith("/mona/blog"));
      expect(repoCalls()).toHaveLength(1);
      clock += 2 * 60 * 1000;
      await app.repoIsPublic(target);
      expect(repoCalls()).toHaveLength(2);
    });

    it("fails with the status only and remembers nothing", async () => {
      const fetch = repoApi(500);
      const app = createGitHubApp({ appId: 1, privateKey, fetch });

      const error = await app.repoIsPublic(target).catch((err) => err);
      expect(error.status).toBe(500);
      expect(error.message).not.toContain("secret body");
      await app.repoIsPublic(target).catch(() => {});
      expect(fetch.mock.calls.filter(([url]) => url.endsWith("/mona/blog"))).toHaveLength(2);
    });
  });

  it("lists the installation's repos and reads its account", async () => {
    const fetch = mockGitHub({ now: Date.now });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });

    expect(await app.listRepos("99")).toEqual({
      repos: [{ id: 7, fullName: "mona/blog" }],
      capped: false,
    });
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer ghs_1");
    expect(await app.getInstallationAccount("99")).toEqual({ id: 42, type: "User" });
    expect(await app.getRepositorySelection("99")).toBe("all");
    expect(await app.getInstallationPermissions("99")).toEqual({
      contents: "write",
      metadata: "read",
    });
  });

  describe("getRepositorySelection", () => {
    const installation = (body) =>
      vi.fn(async () => Response.json({ id: 5, account: { id: 1, type: "User" }, ...body }));

    it("says whether the installation covers all repos or selected ones", async () => {
      const selected = createGitHubApp({
        appId: 1,
        privateKey,
        fetch: installation({ repository_selection: "selected" }),
      });
      expect(await selected.getRepositorySelection("5")).toBe("selected");
      const odd = createGitHubApp({ appId: 1, privateKey, fetch: installation({}) });
      expect(await odd.getRepositorySelection("5")).toBeUndefined();
    });

    it("fails with the status only", async () => {
      const fetch = vi.fn(async () => new Response("secret body", { status: 502 }));
      const app = createGitHubApp({ appId: 1, privateKey, fetch });
      const error = await app.getRepositorySelection("5").catch((err) => err);
      expect(error.status).toBe(502);
      expect(error.message).not.toContain("secret body");
    });
  });

  describe("listRepos", () => {
    const repo = (n) => ({ id: n, full_name: `mona/repo-${String(n).padStart(4, "0")}` });
    // GitHub with `count` repos, newest first, served 100 a page
    function pagedGitHub(count, { withTotal = true } = {}) {
      const all = Array.from({ length: count }, (_, i) => repo(count - i));
      return vi.fn(async (url) => {
        if (url.endsWith("/access_tokens")) {
          return Response.json({ token: "ghs_list", expires_at: new Date().toISOString() });
        }
        const { searchParams } = new URL(url);
        const page = Number(searchParams.get("page"));
        const perPage = Number(searchParams.get("per_page"));
        return Response.json({
          ...(withTotal && { total_count: count }),
          repositories: all.slice((page - 1) * perPage, page * perPage),
        });
      });
    }
    const pages = (fetch) => fetch.mock.calls.filter(([url]) => url.includes("/repositories"));

    it("follows the pages and sorts the repos by name", async () => {
      const fetch = pagedGitHub(250);
      const app = createGitHubApp({ appId: 1, privateKey, fetch });
      const { repos, capped } = await app.listRepos("99");
      expect(capped).toBe(false);
      expect(repos).toHaveLength(250);
      expect(repos[0]).toEqual({ id: 1, fullName: "mona/repo-0001" });
      expect(repos.at(-1)).toEqual({ id: 250, fullName: "mona/repo-0250" });
      expect(pages(fetch)).toHaveLength(3);
      expect(pages(fetch)[2][1].headers.Authorization).toBe("Bearer ghs_list");
    });

    it("stops after a full last page that reaches the total", async () => {
      const fetch = pagedGitHub(200);
      const app = createGitHubApp({ appId: 1, privateKey, fetch });
      expect((await app.listRepos("99")).repos).toHaveLength(200);
      expect(pages(fetch)).toHaveLength(2);
    });

    it("asks for the next page while full pages come without a total", async () => {
      const fetch = pagedGitHub(200, { withTotal: false });
      const app = createGitHubApp({ appId: 1, privateKey, fetch });
      expect((await app.listRepos("99")).repos).toHaveLength(200);
      expect(pages(fetch)).toHaveLength(3);
    });

    it("stops at 1,000 repos and says there were more", async () => {
      const fetch = pagedGitHub(1500);
      const app = createGitHubApp({ appId: 1, privateKey, fetch });
      const { repos, capped } = await app.listRepos("99");
      expect(repos).toHaveLength(1000);
      expect(capped).toBe(true);
      expect(pages(fetch)).toHaveLength(10);
    });

    it("isn't capped at exactly 1,000", async () => {
      const app = createGitHubApp({ appId: 1, privateKey, fetch: pagedGitHub(1000) });
      expect(await app.listRepos("99")).toMatchObject({ capped: false });
    });
  });

  it("reads the repo root and small files with a contents:read token for that repo", async () => {
    const small = Buffer.from("baseurl: /blog\n").toString("base64");
    const fetch = vi.fn(async (url) => {
      if (url.endsWith("/access_tokens")) {
        return Response.json({ token: "ghs_read", expires_at: new Date().toISOString() });
      }
      const base = "https://api.github.com/repos/mona/blog/contents/";
      if (url === base) {
        return Response.json([
          { name: "_config.yml", type: "file", size: 15, sha: "x", download_url: "u" },
          { name: "_posts", type: "dir", size: 0 },
        ]);
      }
      if (url === `${base}_config.yml`) {
        return Response.json({ type: "file", size: 15, encoding: "base64", content: small });
      }
      if (url === `${base}big.yml`) {
        const content = Buffer.alloc(64 * 1024 + 1).toString("base64");
        return Response.json({ type: "file", size: 64 * 1024 + 1, encoding: "base64", content });
      }
      if (url === `${base}_posts`) return Response.json([]);
      return new Response("nope", { status: 404 });
    });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });
    const signal = new AbortController().signal;
    const repo = await app.repoReader(
      { installationId: "99", repoId: "7", repoFullName: "mona/blog" },
      { signal },
    );

    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      repository_ids: [7],
      permissions: { contents: "read" },
    });
    expect(await repo.listRoot()).toEqual([
      { name: "_config.yml", type: "file", size: 15 },
      { name: "_posts", type: "dir", size: 0 },
    ]);
    const [, options] = fetch.mock.calls[1];
    expect(options.method).toBe("GET");
    expect(options.headers.Authorization).toBe("Bearer ghs_read");
    expect(options.redirect).toBe("error");
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(await repo.readFile("_config.yml")).toBe("baseurl: /blog\n");
    expect(await repo.readFile("big.yml")).toBeNull();
    expect(await repo.readFile("_posts")).toBeNull();
    await expect(repo.readFile("missing")).rejects.toThrow(/failed: 404$/);
    // The write token cache is untouched
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/access_tokens"))).toHaveLength(1);
  });

  it("lists Markdown files with one trees call and reads nested files on the branch", async () => {
    const text = Buffer.from("---\ntitle: a\n---\n").toString("base64");
    const fetch = vi.fn(async (url) => {
      if (url.endsWith("/access_tokens")) {
        return Response.json({ token: "ghs_read", expires_at: new Date().toISOString() });
      }
      if (url === "https://api.github.com/repos/mona/blog/git/trees/live/site?recursive=1") {
        return Response.json({
          truncated: true,
          tree: [
            { path: "content", type: "tree" },
            { path: "content/posts/a b.md", type: "blob" },
            { path: "content/posts/c.markdown", type: "blob" },
            { path: "content/posts/pic.jpg", type: "blob" },
            { path: "contentious/x.md", type: "blob" },
            { path: "README.md", type: "blob" },
          ],
        });
      }
      const file = "https://api.github.com/repos/mona/blog/contents/content/posts/a%20b.md";
      if (url === `${file}?ref=live%2Fsite`) {
        return Response.json({ type: "file", size: 17, encoding: "base64", content: text });
      }
      return new Response("nope", { status: 404 });
    });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });
    const repo = await app.repoReader({
      installationId: "99",
      repoId: "7",
      repoFullName: "mona/blog",
      branch: "live/site",
    });

    expect(await repo.listMarkdown("content/")).toEqual([
      "content/posts/a b.md",
      "content/posts/c.markdown",
    ]);
    expect(await repo.readFile("content/posts/a b.md")).toBe("---\ntitle: a\n---\n");
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer ghs_read");
  });

  it("lists the default branch's tree without a branch", async () => {
    const fetch = vi.fn(async (url) => {
      if (url.endsWith("/access_tokens")) {
        return Response.json({ token: "ghs_read", expires_at: new Date().toISOString() });
      }
      if (url === "https://api.github.com/repos/mona/blog/git/trees/HEAD?recursive=1") {
        return Response.json({ tree: [{ path: "a.md", type: "blob" }] });
      }
      return new Response("secret body", { status: 409 });
    });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });
    const repo = await app.repoReader({
      installationId: "99",
      repoId: "7",
      repoFullName: "mona/blog",
    });
    expect(await repo.listMarkdown("")).toEqual(["a.md"]);
    await expect(repo.readFile("x/y.md")).rejects.toThrow(
      /^GitHub GET \/repos\/mona\/blog\/contents\/x\/y\.md failed: 409$/,
    );
  });

  it("stops reading when the caller's signal aborts", async () => {
    const fetch = vi.fn(async (url, { signal }) => {
      if (url.endsWith("/access_tokens")) {
        return Response.json({ token: "ghs_read", expires_at: new Date().toISOString() });
      }
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });
    const controller = new AbortController();
    const repo = await app.repoReader(
      { installationId: "99", repoId: "7", repoFullName: "mona/blog" },
      { signal: controller.signal },
    );
    const listing = repo.listRoot();
    controller.abort(new Error("too slow"));
    await expect(listing).rejects.toThrow("too slow");
  });

  it("reports failures with the status only", async () => {
    const fetch = mockGitHub({ now: Date.now });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });

    await expect(app.getInstallationAccount("5")).rejects.toThrow(
      /^GitHub GET \/app\/installations\/5 failed: 404$/,
    );
  });
});
