// Posts a published note to Bluesky: an app.bsky.feed.post record created with
// com.atproto.repo.createRecord on the user's PDS, through their OAuth session
// (util/bluesky/session.js), so every request is DPoP-bound, refreshed when needed and goes
// through safeFetch.
//
// Lexicons: app.bsky.feed.post, app.bsky.richtext.facet and app.bsky.embed.external.
const { PostError } = require("../postError");
const { BLUESKY_LIMIT } = require("../postLimits");
const { stripPhotoRefs } = require("../images");

// Bluesky counts graphemes, not characters or bytes
const TEXT_LIMIT = BLUESKY_LIMIT;
const CARD_TITLE_LIMIT = 100;
const CARD_DESCRIPTION_LIMIT = 200;
const RECONNECT = "Reconnect Bluesky on Settings";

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

/**
 * The app.bsky.feed.post record. The link goes in the card, not the text, so the whole
 * 300-grapheme budget is the note's. Drafts (no link) are plain text.
 * @param {{ title?: string, note: string, date: Date }} data
 * @param {string} link the post's URL on the blog, or "" for a draft
 * @param {{ langs?: string[] }} [options] langs only when the user configured a language
 */
function postRecord(data, link, { langs } = {}) {
  // Photo references stay in the blog post
  const text = truncateGraphemes(stripPhotoRefs(data.note).trim(), TEXT_LIMIT);
  const record = {
    $type: "app.bsky.feed.post",
    text,
    createdAt: (data.date || new Date()).toISOString(),
  };
  const facets = linkFacets(text);
  if (facets.length) record.facets = facets;
  if (link) record.embed = externalEmbed(data, link);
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

/**
 * A postEverywhere target for Bluesky. getSession is called only when posting, and resolves to
 * the user's OAuthSession (refreshed when needed) or null once the grant is gone.
 * @param {object} options
 * @param {() => Promise<object|null>} options.getSession
 * @param {string[]} [options.langs]
 */
function blueskyTarget({ getSession, langs }) {
  return {
    network: "Bluesky",
    async post(data, link, { signal } = {}) {
      let response;
      let did;
      try {
        const session = await getSession();
        if (!session) throw new PostError(RECONNECT);
        did = session.did;
        response = await session.fetchHandler("/xrpc/com.atproto.repo.createRecord", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repo: did,
            collection: "app.bsky.feed.post",
            record: postRecord(data, link, { langs }),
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
      return postUrlFor(did, uri);
    },
  };
}

module.exports = { blueskyTarget, postRecord, linkFacets, truncateGraphemes, TEXT_LIMIT };
