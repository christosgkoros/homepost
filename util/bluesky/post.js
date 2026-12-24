// Posts a published note to Bluesky: an app.bsky.feed.post record created with
// com.atproto.repo.createRecord on the user's PDS, through their OAuth session
// (util/bluesky/session.js), so every request is DPoP-bound, refreshed when needed and goes
// through safeFetch.
//
// Photos are uploaded first with com.atproto.repo.uploadBlob, through the same session.
//
// Lexicons: app.bsky.feed.post, app.bsky.richtext.facet, app.bsky.embed.external and
// app.bsky.embed.images.
const { PostError } = require("../postError");
const { BLUESKY_LIMIT } = require("../postLimits");
const { stripPhotoRefs } = require("../images");

// Bluesky counts graphemes, not characters or bytes
const TEXT_LIMIT = BLUESKY_LIMIT;
const CARD_TITLE_LIMIT = 100;
const CARD_DESCRIPTION_LIMIT = 200;
const RECONNECT = "Reconnect Bluesky on Settings";
// app.bsky.embed.images: at most 4 images, each blob at most 1,000,000 bytes
const MAX_POST_IMAGES = 4;
const IMAGE_MAX_BYTES = 1000000;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const graphemes = (text) => Array.from(segmenter.segment(text), ({ segment }) => segment);

// Cuts on a grapheme boundary and ends with "…", so the result is at most max graphemes
function truncateGraphemes(text, max) {
  const all = graphemes(text);
  if (all.length <= max) return text;
  return `${all
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

// http(s) URLs, without the punctuation that usually ends the sentence around them
const URL_PATTERN = /https?:\/\/[^\s<>"]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?…'")\]]+$/;

/**
 * A link facet for every URL in the text. Offsets are UTF-8 byte offsets, as the lexicon wants.
 * @param {string} text
 */
function linkFacets(text) {
  const facets = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const uri = match[0].replace(TRAILING_PUNCTUATION, "");
    try {
      new URL(uri);
    } catch {
      continue;
    }
    const byteStart = Buffer.byteLength(text.slice(0, match.index), "utf8");
    facets.push({
      index: { byteStart, byteEnd: byteStart + Buffer.byteLength(uri, "utf8") },
      features: [{ $type: "app.bsky.richtext.facet#link", uri }],
    });
  }
  return facets;
}

// The link card: the note's title, or the start of the note when it has none
function externalEmbed(data, link) {
  const note = stripPhotoRefs(data.note).trim();
  const title = (data.title || "").trim();
  return {
    $type: "app.bsky.embed.external",
    external: {
      uri: link,
      title: truncateGraphemes(title || note, CARD_TITLE_LIMIT),
      description: title ? truncateGraphemes(note, CARD_DESCRIPTION_LIMIT) : "",
    },
  };
}

// The photos, with their alt text, in the order they were attached
function imagesEmbed(images) {
  return {
    $type: "app.bsky.embed.images",
    images: images.map(({ alt, blob }) => ({ alt: String(alt ?? "").trim(), image: blob })),
  };
}

/**
 * The app.bsky.feed.post record. The link goes in the card, not the text, so the whole
 * 300-grapheme budget is the note's. Drafts (no link) are plain text. Uploaded photos are
 * embedded instead of the card: a post has one embed.
 * @param {{ title?: string, note: string, date: Date }} data
 * @param {string} link the post's URL on the blog, or "" for a draft
 * @param {{ langs?: string[], images?: { alt: string, blob: object }[] }} [options] langs only
 *   when the user configured a language; images are blobs uploadBlob returned
 */
function postRecord(data, link, { langs, images = [] } = {}) {
  // Photo references stay in the blog post
  const text = truncateGraphemes(stripPhotoRefs(data.note).trim(), TEXT_LIMIT);
  const record = {
    $type: "app.bsky.feed.post",
    text,
    createdAt: (data.date || new Date()).toISOString(),
  };
  const facets = linkFacets(text);
  if (facets.length) record.facets = facets;
  if (images.length) record.embed = imagesEmbed(images.slice(0, MAX_POST_IMAGES));
  else if (link) record.embed = externalEmbed(data, link);
  if (langs?.length) record.langs = langs;
  return record;
}

// at://<did>/app.bsky.feed.post/<rkey> → the post on bsky.app
function postUrlFor(did, uri) {
  const rkey = typeof uri === "string" ? uri.split("/").pop() : "";
  if (!/^[A-Za-z0-9._:~-]{1,512}$/.test(rkey)) return undefined;
  return `https://bsky.app/profile/${encodeURIComponent(did)}/post/${rkey}`;
}

// The library's errors for a session that can't be used any more (refresh refused, revoked)
function isGoneError(err) {
  const { isExpectedSessionError } = require("@atproto/oauth-client-node");
  return isExpectedSessionError(err);
}

const photoCount = (n) => (n === 1 ? "1 photo" : `${n} photos`);

// Uploads one photo with com.atproto.repo.uploadBlob and resolves to its blob ref, or throws
async function uploadBlob(session, { bytes, type }, signal) {
  const response = await session.fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
    method: "POST",
    headers: { "content-type": type },
    body: bytes,
    signal,
  });
  // Only the status is kept, never the body
  if (!response.ok) throw Object.assign(new Error("Upload failed"), { status: response.status });
  const { blob } = await response.json();
  if (!blob || typeof blob !== "object") throw new Error("Upload failed");
  return blob;
}

/**
 * The photos to embed, uploaded: [{ alt, blob }], plus notes for the success page. Photos past
 * the fourth, or over Bluesky's size limit, are left out. When any upload fails the post has no
 * photos at all (it never fails because of them): the text and link card go out alone.
 * @param {object} session
 * @param {{ bytes: Buffer, type: string, alt?: string }[]} photos
 * @param {AbortSignal} [signal]
 */
async function uploadPhotos(session, photos, signal) {
  const notes = [];
  const fits = photos.filter(({ bytes }) => bytes.length <= IMAGE_MAX_BYTES);
  const tooBig = photos.length - fits.length;
  if (tooBig) {
    notes.push(`Left out ${photoCount(tooBig)} over Bluesky's 1 MB limit`);
  }
  const chosen = fits.slice(0, MAX_POST_IMAGES);
  if (fits.length > chosen.length) {
    notes.push(`Left out ${photoCount(fits.length - chosen.length)}: Bluesky takes 4`);
  }
  if (!chosen.length) return { images: [], notes };
  try {
    const blobs = await Promise.all(chosen.map((photo) => uploadBlob(session, photo, signal)));
    return { images: chosen.map(({ alt }, i) => ({ alt, blob: blobs[i] })), notes };
  } catch (err) {
    signal?.throwIfAborted();
    // A connection made before photos were shared wasn't granted blob uploads
    const hint = [401, 403].includes(err?.status)
      ? ". Reconnect Bluesky on Settings to fix it"
      : "";
    console.error(`Bluesky photo upload failed${err?.status ? `: HTTP ${err.status}` : ""}`);
    return { images: [], notes: [`Shared without photos: an upload failed${hint}`] };
  }
}

/**
 * A postEverywhere target for Bluesky. getSession is called only when posting, and resolves to
 * the user's OAuthSession (refreshed when needed) or null once the grant is gone. With photos it
 * resolves to { url, notes } when something about them needs saying, else to the URL.
 * @param {object} options
 * @param {() => Promise<object|null>} options.getSession
 * @param {string[]} [options.langs]
 */
function blueskyTarget({ getSession, langs }) {
  return {
    network: "Bluesky",
    /**
     * @param {object} data
     * @param {string} link
     * @param {{ signal?: AbortSignal, photos?: object[] }} [options]
     */
    async post(data, link, { signal, photos = [] } = {}) {
      let response;
      let did;
      let notes;
      try {
        const session = await getSession();
        if (!session) throw new PostError(RECONNECT);
        did = session.did;
        const uploaded = photos.length ? await uploadPhotos(session, photos, signal) : null;
        const images = uploaded?.images || [];
        notes = uploaded?.notes || [];
        response = await session.fetchHandler("/xrpc/com.atproto.repo.createRecord", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repo: did,
            collection: "app.bsky.feed.post",
            record: postRecord(data, link, { langs, images }),
          }),
          signal,
        });
      } catch (err) {
        if (err instanceof PostError) throw err;
        if (isGoneError(err)) throw new PostError(RECONNECT);
        throw err;
      }
      // The user sees the status only, never the body
      if (response.status === 401) throw new PostError(RECONNECT);
      if (!response.ok) throw new PostError(`HTTP ${response.status}`);
      const { uri } = await response.json();
      const url = postUrlFor(did, uri);
      return notes.length ? { url, notes } : url;
    },
  };
}

module.exports = {
  blueskyTarget,
  postRecord,
  linkFacets,
  truncateGraphemes,
  TEXT_LIMIT,
  IMAGE_MAX_BYTES,
};
