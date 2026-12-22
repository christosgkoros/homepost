const config = require("../config");

const TIMEOUT_MS = 5000;

// An error whose message is safe to show the user and to log (no tokens, no response bodies)
class PostError extends Error {}

// Mastodon allows 500 characters; leave room for the link
function mastodonStatus(data, link) {
  const note = data.note.length > 450 ? `${data.note.substring(0, 447)}...` : data.note;
  return link ? `${note}\n\n${link}` : note;
}

// A target posts one note and resolves to the post's URL, or throws
function mastodonTarget({ host, token }) {
  return {
    network: "Mastodon",
    async post(data, link, { signal } = {}) {
      const body = new URLSearchParams();
      body.append("status", mastodonStatus(data, link));
      const response = await fetch(`${host}/api/v1/statuses`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Bearer ${token}`,
        },
        body,
        redirect: "follow",
        signal,
      });
      if (!response.ok) throw new PostError(`HTTP ${response.status}`);
      const { url } = await response.json();
      return url;
    },
  };
}

// The networks configured today; Mastodon comes from MASTODON_* until #20 makes it per user
function configuredTargets(cfg = config) {
  const targets = [];
  if (cfg.mastodon_host && cfg.mastodon_token) {
    targets.push(mastodonTarget({ host: cfg.mastodon_host, token: cfg.mastodon_token }));
  }
  return targets;
}

// Only https links are shown, so a network can't hand back a javascript: URL
function safeUrl(url) {
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

// Errors we didn't raise ourselves may quote anything, so they get a fixed message
function safeReason(error) {
  if (error instanceof PostError) return error.message;
  if (error?.name === "TimeoutError") return "Timed out";
  return "Could not reach the server";
}

async function postOne(target, data, link, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new PostError("Timed out");
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([target.post(data, link, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Posts to every target at once; each one gets { network, ok, url?, error? }
async function postEverywhere(data, link, targets, { timeoutMs = TIMEOUT_MS } = {}) {
  const settled = await Promise.allSettled(
    targets.map((target) => postOne(target, data, link, timeoutMs)),
  );
  return settled.map((outcome, i) => {
    const { network } = targets[i];
    if (outcome.status === "fulfilled") {
      console.log(`Posted to ${network}`);
      return { network, ok: true, url: safeUrl(outcome.value) };
    }
    const error = safeReason(outcome.reason);
    console.error(`${network} post failed: ${error}`);
    return { network, ok: false, error };
  });
}

module.exports = { postEverywhere, configuredTargets, mastodonTarget, PostError };
