// Shares a published note on the networks the signed-in user has connected (Mastodon, Bluesky).
const { PostError } = require("./postError");
const { blueskyTarget } = require("./bluesky/post");
const { MASTODON_LIMIT, MASTODON_KEEP } = require("./postLimits");
const { stripPhotoRefs } = require("./images");
const { hasMedia, LEGACY_SCOPE } = require("./mastodon");

const TIMEOUT_MS = 5000;
// Uploading up to four photos first takes longer than a text post
const PHOTO_TIMEOUT_MS = 20000;
// Mastodon's uploads (and their processing) get this long, so the status still goes out in time
const MASTODON_MEDIA_BUDGET_MS = 12000;
const MAX_MASTODON_PHOTOS = 4;
const MASTODON_RECONNECT_FOR_PHOTOS = "Reconnect Mastodon to share photos";

// Mastodon allows 500 characters; leave room for the link. Photo references stay in the blog post.
function mastodonStatus(data, link) {
  const text = stripPhotoRefs(data.note);
  const note = text.length > MASTODON_LIMIT ? `${text.substring(0, MASTODON_KEEP)}...` : text;
  return link ? `${note}\n\n${link}` : note;
}

const photoCount = (n) => (n === 1 ? "1 photo" : `${n} photos`);

/**
 * The photos to attach, uploaded: their media ids in order, plus notes for the success page.
 * Photos past the instance's limit (at most 4) or over its size limit are left out. When any
 * upload fails or runs past MASTODON_MEDIA_BUDGET_MS the status goes out without photos: they
 * never fail the post.
 */
async function uploadMastodonPhotos(client, instance, token, photos, signal) {
  const deadline = Date.now() + MASTODON_MEDIA_BUDGET_MS;
  const limits = await client.mediaLimits(instance, { timeoutMs: MASTODON_MEDIA_BUDGET_MS / 2 });
  const notes = [];
  const fits = photos.filter(({ bytes }) => bytes.length <= limits.imageSizeLimit);
  if (photos.length > fits.length) {
    const mb = Math.floor(limits.imageSizeLimit / (1024 * 1024));
    notes.push(
      `Left out ${photoCount(photos.length - fits.length)} over Mastodon's ${mb} MB limit`,
    );
  }
  const max = Math.min(MAX_MASTODON_PHOTOS, limits.maxAttachments);
  const chosen = fits.slice(0, max);
  if (fits.length > chosen.length) {
    notes.push(`Left out ${photoCount(fits.length - chosen.length)}: Mastodon takes ${max}`);
  }
  if (!chosen.length) return { mediaIds: [], notes };
  try {
    const mediaIds = await Promise.all(
      chosen.map((photo) => client.uploadMedia(instance, token, photo, { deadline, signal })),
    );
    return { mediaIds, notes };
  } catch (err) {
    signal?.throwIfAborted();
    // The message carries the HTTP status at most, never a body or the token
    console.error(`Mastodon photo upload failed: ${err?.message}`);
    return { mediaIds: [], notes: [`Shared without photos: an upload failed or timed out`] };
  }
}

/**
 * A target posts one note and resolves to the post's URL, or to { url, notes } when something
 * about its photos needs saying; or throws. It posts through util/mastodon.js, so the user's
 * instance is only ever reached through safeFetch (no redirects). The token is read only when
 * posting, so a storage or decryption failure is a failed post, never a failed publish.
 * @param {object} options
 * @param {string} options.instance the user's instance origin, e.g. "https://mastodon.social"
 * @param {() => Promise<string|null>} options.getToken
 * @param {object} options.client util/mastodon.js's createMastodonClient()
 * @param {string} [options.scopes] the connection's scopes; without write:media (connections
 *   made before photos were shared) posts stay text-only
 */
function mastodonTarget({ instance, getToken, client, scopes = LEGACY_SCOPE }) {
  return {
    network: "Mastodon",
    /**
     * @param {object} data
     * @param {string} link
     * @param {{ signal?: AbortSignal, photos?: object[] }} [options]
     */
    async post(data, link, { signal, photos = [] } = {}) {
      const token = await getToken();
      if (!token) throw new PostError("Not connected");
      try {
        let mediaIds = [];
        let notes = [];
        if (photos.length && !hasMedia(scopes)) notes = [MASTODON_RECONNECT_FOR_PHOTOS];
        else if (photos.length) {
          ({ mediaIds, notes } = await uploadMastodonPhotos(
            client,
            instance,
            token,
            photos,
            signal,
          ));
        }
        const status = mastodonStatus(data, link);
        const { url } = await client.postStatus(instance, token, status, { mediaIds });
        return notes.length ? { url, notes } : url;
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
  const { instance, scopes } = connection;
  return [mastodonTarget({ instance, getToken, client, scopes })];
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
 *   as committed (metadata stripped), handed to every target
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
