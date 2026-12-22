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
    if (url.endsWith("/installation/repositories?per_page=100")) {
      return Response.json({ repositories: [{ id: 7, full_name: "mona/blog", private: true }] });
    }
    if (url === "https://api.github.com/app/installations/99") {
      return Response.json({
        id: 99,
        account: { id: 42, login: "mona", type: "User" },
        permissions: { contents: "write", metadata: "read" },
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

  it("lists the installation's repos and reads its account", async () => {
    const fetch = mockGitHub({ now: Date.now });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });

    expect(await app.listRepos("99")).toEqual([{ id: 7, fullName: "mona/blog" }]);
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer ghs_1");
    expect(await app.getInstallationAccount("99")).toEqual({ id: 42, type: "User" });
    expect(await app.getInstallationPermissions("99")).toEqual({
      contents: "write",
      metadata: "read",
    });
  });

  it("reports failures with the status only", async () => {
    const fetch = mockGitHub({ now: Date.now });
    const app = createGitHubApp({ appId: 1, privateKey, fetch });

    await expect(app.getInstallationAccount("5")).rejects.toThrow(
      /^GitHub GET \/app\/installations\/5 failed: 404$/,
    );
  });
});
