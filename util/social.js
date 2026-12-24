// Shares a published note on the networks the signed-in user has connected (Mastodon, Bluesky).
const { PostError } = require("./postError");
const { blueskyTarget } = require("./bluesky/post");
const { MASTODON_LIMIT, MASTODON_KEEP } = require("./postLimits");
const { stripPhotoRefs } = require("./images");

const TIMEOUT_MS = 5000;
// Uploading up to four photos first takes longer than a text post
const PHOTO_TIMEOUT_MS = 20000;

// Mastodon allows 500 characters; leave room for the link. Photo references stay in the blog post.
function mastodonStatus(data, link) {
  const text = stripPhotoRefs(data.note);
  const note = text.length > MASTODON_LIMIT ? `${text.substring(0, MASTODON_KEEP)}...` : text;
  return link ? `${note}\n\n${link}` : note;
}

/**
 * A target posts one note and resolves to the post's URL, or throws. It posts through
 * util/mastodon.js, so the user's instance is only ever reached through safeFetch (no
 * redirects). The token is read only when posting, so a storage or decryption failure is a
 * failed post, never a failed publish.
 * @param {object} options
 * @param {string} options.instance the user's instance origin, e.g. "https://mastodon.social"
 * @param {() => Promise<string|null>} options.getToken
 * @param {{ postStatus: Function }} options.client util/mastodon.js's createMastodonClient()
 */
function mastodonTarget({ instance, getToken, client }) {
  return {
    network: "Mastodon",
    // Photos aren't attached on Mastodon yet: its posts stay text-only
    async post(data, link) {
      const token = await getToken();
      if (!token) throw new PostError("Not connected");
      try {
        const { url } = await client.postStatus(instance, token, mastodonStatus(data, link));
        return url;
      } catch (err) {
        // The user sees the HTTP status only; anything else gets the generic message
        if (Number.isInteger(err?.status)) throw new PostError(`HTTP ${err.status}`);
        throw err;
      }
    },
  };
}

/**
 * The networks this user has connected; none when they haven't connected Mastodon.
 * @param {string} userId
 * @param {{ store: object, client: object }} deps store is db/mastodon.js, client util/mastodon.js
 */
async function userTargets(userId, { store, client }) {
  const connection = await store.getConnection(userId);
  if (!connection) return [];
  const getToken = () => store.getToken(userId);
  return [mastodonTarget({ instance: connection.instance, getToken, client })];
}

/**
 * Bluesky, when this user has connected it; none otherwise. The session is restored (and
 * refreshed) only when posting.
 * @param {string} userId
 * @param {{ store: object, getSession: () => Promise<object|null> }} deps store is db/bluesky.js
 */
async function blueskyTargets(userId, { store, getSession }) {
  const connection = await store.getConnection(userId);
  if (!connection) return [];
  return [blueskyTarget({ getSession })];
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

async function postOne(target, data, link, photos, timeoutMs) {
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
    const post = target.post(data, link, { signal: controller.signal, photos });
    return await Promise.race([post, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// A target resolves to its post's URL, or to { url, notes } when it has something to say about
// the post (such as photos it left out). Notes are fixed messages of our own.
function postedResult(network, value) {
  const { url, notes } = value && typeof value === "object" ? value : { url: value };
  const result = { network, ok: true, url: safeUrl(url) };
  if (Array.isArray(notes) && notes.length) result.notes = notes.map(String);
  return result;
}

/**
 * Posts to every target at once; each one gets { network, ok, url?, notes?, error? }.
 * @param {object} data the note
 * @param {string} link the post's URL on the blog, or ""
 * @param {object[]} targets
 * @param {object} [options]
 * @param {{ bytes: Buffer, type: string, alt: string }[]} [options.photos] the published photos,
 *   as committed (metadata stripped), handed to every target; Mastodon ignores them for now
 * @param {number} [options.timeoutMs] per target; longer by default when there are photos
 */
async function postEverywhere(data, link, targets, { photos = [], timeoutMs } = {}) {
  const timeout = timeoutMs ?? (photos.length ? PHOTO_TIMEOUT_MS : TIMEOUT_MS);
  const settled = await Promise.allSettled(
    targets.map((target) => postOne(target, data, link, photos, timeout)),
  );
  return settled.map((outcome, i) => {
    const { network } = targets[i];
    if (outcome.status === "fulfilled") {
      console.log(`Posted to ${network}`);
      return postedResult(network, outcome.value);
    }
    const error = safeReason(outcome.reason);
    console.error(`${network} post failed: ${error}`);
    return { network, ok: false, error };
  });
}

module.exports = { postEverywhere, userTargets, blueskyTargets, mastodonTarget, PostError };
