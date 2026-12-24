// Accept owner/repo, owner/repo.git or a full github.com URL
function parseRepo(repo) {
  return (repo || "")
    .trim()
    .replace(/^(https?:\/\/)?github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

const TIMEOUT_MS = 10_000;

// A ref update that lost a race to another push
const RACE_STATUSES = new Set([409, 422]);

// Creates or updates files ([{ path, content }], content a string or a Buffer) in target.repo
// (owner/repo) as one commit through the git data API, with target.token.
// target.author ({ name, email }) is the commit author; the committer is the token's App.
// target.branch is the branch to commit to; empty means the repo's default branch.
// Resolves to the new commit. Errors carry the status only, never a response body.
async function commitFiles(files, message, target, fetch = globalThis.fetch) {
  const { repo, token, author, branch } = target;
  const base = `https://api.github.com/repos/${parseRepo(repo)}`;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "homepost",
  };

  /** @returns {Promise<any>} the parsed JSON body */
  async function call(label, path, method = "GET", body = undefined) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body ? { ...headers, "Content-Type": "application/json" } : headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw Object.assign(new Error(`GitHub ${label} failed: ${response.status}`), {
        status: response.status,
      });
    }
    return response.json();
  }

  const branchName = branch || (await call("GET repo", "")).default_branch;
  const ref = `heads/${branchName.split("/").map(encodeURIComponent).join("/")}`;

  // Blobs don't depend on the head, so a retry reuses them. Everything is sent base64 so
  // binary files survive.
  const blobs = await Promise.all(
    files.map(({ content }) =>
      call("POST blob", "/git/blobs", "POST", {
        content: Buffer.from(content).toString("base64"),
        encoding: "base64",
      }),
    ),
  );
  const entries = files.map(({ path }, i) => ({
    path,
    mode: "100644",
    type: "blob",
    sha: blobs[i].sha,
  }));

  async function attempt() {
    const head = (await call("GET ref", `/git/ref/${ref}`)).object.sha;
    const baseTree = (await call("GET commit", `/git/commits/${head}`)).tree.sha;
    const tree = await call("POST tree", "/git/trees", "POST", {
      base_tree: baseTree,
      tree: entries,
    });
    const commit = await call("POST commit", "/git/commits", "POST", {
      message,
      tree: tree.sha,
      parents: [head],
      ...(author ? { author } : {}),
    });
    try {
      await call("PATCH ref", `/git/refs/${ref}`, "PATCH", { sha: commit.sha, force: false });
    } catch (error) {
      error.raced = RACE_STATUSES.has(error.status);
      throw error;
    }
    return commit;
  }

  try {
    return await attempt();
  } catch (error) {
    // Someone else moved the branch between reading and updating it: build on the new head once
    if (!error.raced) throw error;
    return attempt();
  }
}

module.exports = { commitFiles, parseRepo };
