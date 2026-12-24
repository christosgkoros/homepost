const crypto = require("node:crypto");

// Acting as the GitHub App: a JWT signed with the App's private key, traded for short-lived
// installation tokens. Tokens stay in this process's memory only.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app
const API = "https://api.github.com";
const TIMEOUT_MS = 10_000;
const REFRESH_EARLY_MS = 5 * 60 * 1000; //mint a new token this long before the old one expires
const MAX_READ_BYTES = 64 * 1024; //repoReader skips bigger files

const b64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

// RS256 JWT. iat is backdated a minute for clock drift; GitHub allows at most 10 minutes.
function createAppJwt({ appId, privateKey, now = Date.now() }) {
  if (!appId || !privateKey) {
    throw new Error("Publishing needs GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY");
  }
  const iat = Math.floor(now / 1000) - 60;
  const unsigned = `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url({ iat, exp: iat + 540, iss: String(appId) })}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey);
  return `${unsigned}.${signature.toString("base64url")}`;
}

function createGitHubApp({ appId, privateKey, fetch = globalThis.fetch, now = Date.now }) {
  const cache = new Map(); //"installation:repo" -> { token, expiresAt }

  // Errors carry the status only, never the response body
  // signal, when given, can end the call before the timeout does
  /**
   * @param {string} path
   * @param {{ method?: string, token?: string, body?: object, signal?: AbortSignal }} [options]
   * @returns {Promise<any>} the parsed JSON body
   */
  async function api(path, { method = "GET", token, body, signal } = {}) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token || createAppJwt({ appId, privateKey, now: now() })}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "homepost",
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) {
      throw Object.assign(
        new Error(`GitHub ${method} ${path.split("?")[0]} failed: ${res.status}`),
        { status: res.status },
      );
    }
    return res.json();
  }

  async function mint(installationId, body, signal = undefined) {
    const id = encodeURIComponent(installationId);
    const { token, expires_at } = await api(`/app/installations/${id}/access_tokens`, {
      method: "POST",
      body,
      signal,
    });
    return { token, expiresAt: Date.parse(expires_at) };
  }

  return {
    // The account the App was installed on: { id, type } (type is "User" or "Organization")
    async getInstallationAccount(installationId) {
      const { account } = await api(`/app/installations/${encodeURIComponent(installationId)}`);
      return { id: account.id, type: account.type };
    },

    // What the installation was granted, such as { contents: "write", metadata: "read" }
    async getInstallationPermissions(installationId) {
      const { permissions } = await api(`/app/installations/${encodeURIComponent(installationId)}`);
      return { ...permissions };
    },

    // Repos the installation can see (first 100), for the repo picker
    async listRepos(installationId) {
      const { token } = await mint(installationId, { permissions: { metadata: "read" } });
      const { repositories } = await api("/installation/repositories?per_page=100", { token });
      return repositories.map((repo) => ({ id: repo.id, fullName: repo.full_name }));
    },

    // A token that can write contents to one repo only, reused until shortly before it expires
    async repoToken({ installationId, repoId }) {
      const key = `${installationId}:${repoId}`;
      const cached = cache.get(key);
      if (cached && cached.expiresAt - REFRESH_EARLY_MS > now()) return cached.token;
      const fresh = await mint(installationId, {
        repository_ids: [Number(repoId)],
        permissions: { contents: "write" },
      });
      cache.set(key, fresh);
      return fresh.token;
    },

    // Read-only access to the top of one repo, for guessing the site type at setup, with a
    // contents:read token for that repo only: { listRoot, readFile }. Nothing read is kept.
    /**
     * @param {{ installationId: string|number, repoId: string|number, repoFullName: string }} repo
     * @param {{ signal?: AbortSignal }} [options]
     */
    async repoReader({ installationId, repoId, repoFullName }, { signal } = {}) {
      const { token } = await mint(
        installationId,
        { repository_ids: [Number(repoId)], permissions: { contents: "read" } },
        signal,
      );
      const repo = String(repoFullName).split("/").map(encodeURIComponent).join("/");
      const base = `/repos/${repo}/contents`;
      return {
        // The root's entries: [{ name, type, size }]
        async listRoot() {
          const entries = await api(`${base}/`, { token, signal });
          if (!Array.isArray(entries)) return [];
          return entries.map(({ name, type, size }) => ({ name, type, size }));
        },
        // One root file's text, or null when it isn't a file or is over 64 KB
        async readFile(name) {
          const entry = await api(`${base}/${encodeURIComponent(name)}`, { token, signal });
          if (entry?.type !== "file" || entry.encoding !== "base64") return null;
          if (!(entry.size <= MAX_READ_BYTES)) return null;
          const bytes = Buffer.from(entry.content || "", "base64");
          return bytes.length <= MAX_READ_BYTES ? bytes.toString("utf8") : null;
        },
      };
    },
  };
}

// Where the user installs the App, or changes which repos it can see
function installUrl(slug) {
  return `https://github.com/apps/${encodeURIComponent(slug || "")}/installations/new`;
}

module.exports = { createAppJwt, createGitHubApp, installUrl, MAX_READ_BYTES };
