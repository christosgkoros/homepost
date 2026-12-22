// Accept owner/repo, owner/repo.git or a full github.com URL
function parseRepo(repo) {
  return (repo || "")
    .trim()
    .replace(/^(https?:\/\/)?github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

const TIMEOUT_MS = 10_000;

// Creates or updates a file in target.repo (owner/repo) as a single commit, with target.token.
// target.author ({ name, email }) is the commit author; the committer is the token's App.
// target.branch is the branch to commit to; empty means the repo's default branch.
async function commitFile(path, content, message, target, fetch = globalThis.fetch) {
  const { repo, token, author, branch } = target;
  const url = `https://api.github.com/repos/${parseRepo(repo)}/contents/${path}`;
  const getUrl = branch ? `${url}?ref=${encodeURIComponent(branch)}` : url;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "hugo-note-taker",
  };
  const options = { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) };

  // Updating an existing file requires its current blob sha. Errors carry the status only.
  const existing = await fetch(getUrl, { headers, ...options });
  if (!existing.ok && existing.status !== 404) {
    throw new Error(`GitHub GET ${path} failed: ${existing.status}`);
  }
  const body = { message, content: Buffer.from(content).toString("base64") };
  if (existing.ok) body.sha = (await existing.json()).sha;
  if (author) body.author = author;
  if (branch) body.branch = branch;

  const response = await fetch(url, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...options,
  });
  if (!response.ok) throw new Error(`GitHub PUT ${path} failed: ${response.status}`);
  return response.json();
}

module.exports = { commitFile, parseRepo };
