const crypto = require("node:crypto");

// Acting as the GitHub App: a JWT signed with the App's private key, traded for short-lived
// installation tokens. Tokens stay in this process's memory only.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app
const API = "https://api.github.com";
const TIMEOUT_MS = 10_000;
const REFRESH_EARLY_MS = 5 * 60 * 1000; //mint a new token this long before the old one expires
const MAX_READ_BYTES = 64 * 1024; //repoReader skips bigger files
const READ_TIMEOUT_MS = 5000; //how long a repoReader caller waits for GitHub (setup, post check)
const VISIBILITY_TTL_MS = 10 * 60 * 1000; //how long repoIsPublic remembers an answer
const REPOS_PER_PAGE = 100; //the most GitHub returns per page
const MAX_REPOS = 1000; //listRepos stops paging here
const MARKDOWN = /\.(md|markdown)$/i;
const encodePath = (path) => String(path).split("/").map(encodeURIComponent).join("/");

const sortByName = (repos) =>
  repos.sort((a, b) => a.fullName.localeCompare(b.fullName, "en", { sensitivity: "base" }));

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

// credentials, when given, is read on every call instead of appId and privateKey, so an App
// created after start (routes/localSetup.js) is used without a restart
function createGitHubApp({
  appId,
  privateKey,
  credentials = () => ({ appId, privateKey }),
  fetch = globalThis.fetch,
  now = Date.now,
}) {
  const cache = new Map(); //"installation:repo" -> { token, expiresAt }
  const visibility = new Map(); //"installation:repo" -> { isPublic, expiresAt }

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
        Authorization: `Bearer ${token || createAppJwt({ ...credentials(), now: now() })}`,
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

  // A token that can write contents to one repo only, reused until shortly before it expires
  async function repoToken({ installationId, repoId }) {
    const key = `${installationId}:${repoId}`;
    const cached = cache.get(key);
    if (cached && cached.expiresAt - REFRESH_EARLY_MS > now()) return cached.token;
    const fresh = await mint(installationId, {
      repository_ids: [Number(repoId)],
      permissions: { contents: "write" },
    });
    cache.set(key, fresh);
    return fresh.token;
  }

  return {
    // The account the App was installed on: { id, type } (type is "User" or "Organization")
    async getInstallationAccount(installationId) {
      const { account } = await api(`/app/installations/${encodeURIComponent(installationId)}`);
      return { id: account.id, type: account.type };
    },

    // Whether the installation covers "all" the account's repos or only "selected" ones, from
    // the same call as getInstallationAccount; undefined when GitHub says neither. Publish
    // tokens are limited to one repo either way.
    /**
     * @param {string|number} installationId
     * @param {{ signal?: AbortSignal }} [options]
     */
    async getRepositorySelection(installationId, { signal } = {}) {
      const { repository_selection: selection } = await api(
        `/app/installations/${encodeURIComponent(installationId)}`,
        { signal },
      );
      return selection === "all" || selection === "selected" ? selection : undefined;
    },

    // What the installation was granted, such as { contents: "write", metadata: "read" }
    async getInstallationPermissions(installationId) {
      const { permissions } = await api(`/app/installations/${encodeURIComponent(installationId)}`);
      return { ...permissions };
    },

    // Repos the installation can see, for the repo picker, sorted by name: { repos, capped }.
    // Pages through up to MAX_REPOS; capped says GitHub had more than that.
    async listRepos(installationId) {
      const { token } = await mint(installationId, { permissions: { metadata: "read" } });
      const repos = [];
      for (let page = 1; ; page++) {
        const { repositories = [], total_count: total } = await api(
          `/installation/repositories?per_page=${REPOS_PER_PAGE}&page=${page}`,
          { token },
        );
        for (const repo of repositories) repos.push({ id: repo.id, fullName: repo.full_name });
        const more =
          repositories.length === REPOS_PER_PAGE &&
          (typeof total !== "number" || repos.length < total);
        if (!more) return { repos: sortByName(repos), capped: false };
        if (repos.length >= MAX_REPOS) return { repos: sortByName(repos), capped: true };
      }
    },

    repoToken,

    // Whether anyone can read the repo on GitHub (GET /repos/{owner}/{repo}, with the cached
    // repoToken), so the pages can warn that drafts committed there are public. Only a repo
    // GitHub calls public is; internal and private ones aren't. The answer is kept in memory
    // for 10 minutes, never stored. Errors carry the status only.
    /**
     * @param {{ installationId: string|number, repoId: string|number, repoFullName: string }} repo
     * @param {{ signal?: AbortSignal }} [options]
     */
    async repoIsPublic({ installationId, repoId, repoFullName }, { signal } = {}) {
      const key = `${installationId}:${repoId}`;
      const cached = visibility.get(key);
      if (cached && cached.expiresAt > now()) return cached.isPublic;
      const token = await repoToken({ installationId, repoId });
      const repo = await api(`/repos/${encodePath(repoFullName)}`, { token, signal });
      const isPublic = repo?.private === false && (repo.visibility ?? "public") === "public";
      visibility.set(key, { isPublic, expiresAt: now() + VISIBILITY_TTL_MS });
      return isPublic;
    },

    // Read-only access to one repo, for guessing the site type at setup and checking existing
    // posts, with a contents:read token for that repo only: { listRoot, readFile, listMarkdown }.
    // branch, when given, is read instead of the default branch. Nothing read is kept.
    /**
     * @param {{ installationId: string|number, repoId: string|number, repoFullName: string, branch?: string }} repo
     * @param {{ signal?: AbortSignal }} [options]
     */
    async repoReader({ installationId, repoId, repoFullName, branch }, { signal } = {}) {
      const { token } = await mint(
        installationId,
        { repository_ids: [Number(repoId)], permissions: { contents: "read" } },
        signal,
      );
      const repo = encodePath(repoFullName);
      const base = `/repos/${repo}/contents`;
      const ref = branch ? `?ref=${encodeURIComponent(branch)}` : "";
      return {
        // The root's entries: [{ name, type, size }]
        async listRoot() {
          const entries = await api(`${base}/${ref}`, { token, signal });
          if (!Array.isArray(entries)) return [];
          return entries.map(({ name, type, size }) => ({ name, type, size }));
        },
        // The paths of the Markdown files below dir ("" for the whole repo), from one recursive
        // trees call. GitHub truncates a huge repo's tree; what came back is enough to sample.
        async listMarkdown(dir) {
          const prefix = dir ? `${String(dir).replace(/\/+$/, "")}/` : "";
          const tree = encodePath(branch || "HEAD");
          const listing = await api(`/repos/${repo}/git/trees/${tree}?recursive=1`, {
            token,
            signal,
          });
          if (!Array.isArray(listing?.tree)) return [];
          return listing.tree
            .filter(({ type, path }) => type === "blob" && typeof path === "string")
            .map(({ path }) => path)
            .filter((path) => path.startsWith(prefix) && MARKDOWN.test(path));
        },
        // One file's text, by its path from the root (each segment encoded), or null when it
        // isn't a file or is over 64 KB
        async readFile(path) {
          const entry = await api(`${base}/${encodePath(path)}${ref}`, { token, signal });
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

// Where the user changes which repos an installation on their own account can see
function installationSettingsUrl(installationId) {
  return `https://github.com/settings/installations/${encodeURIComponent(installationId)}`;
}

module.exports = {
  createAppJwt,
  createGitHubApp,
  installUrl,
  installationSettingsUrl,
  MAX_READ_BYTES,
  MAX_REPOS,
  READ_TIMEOUT_MS,
};
