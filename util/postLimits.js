// Where each network cuts a shared post. util/social.js and util/bluesky/post.js shorten posts
// with these limits, and the composer counts against the same ones: the page renders them into
// data attributes that public/javascripts/composer.js reads, so the browser has no copy.

// Mastodon allows 500 characters. A note of up to 450 is posted whole; a longer one keeps its
// first 447 and "...", which leaves room for the link.
const MASTODON_LIMIT = 450;
const MASTODON_KEEP = 447;

// Bluesky allows 300 graphemes (an emoji is one, however many code units it takes)
const BLUESKY_LIMIT = 300;

const { stripPhotoRefs } = require("./images");

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const graphemeCount = (text) => Array.from(segmenter.segment(text)).length;

// How each network counts a note, the same way the code that shortens it does: Mastodon by
// UTF-16 length of the note as submitted, Bluesky by graphemes of the trimmed note
const NETWORKS = {
  Mastodon: { limit: MASTODON_LIMIT, unit: "characters", count: (note) => note.length },
  Bluesky: { limit: BLUESKY_LIMIT, unit: "graphemes", count: (note) => graphemeCount(note.trim()) },
};

/**
 * One counter per connected network, in the order given.
 * @param {string} note
 * @param {string[]} networks e.g. ["Mastodon", "Bluesky"]
 * @returns {{ network: string, limit: number, unit: string, count: number, over: boolean }[]}
 */
function noteCounters(note, networks) {
  return networks
    .filter((network) => Object.hasOwn(NETWORKS, network))
    .map((network) => {
      const { limit, unit, count } = NETWORKS[network];
      // Counted as it is posted: without photo references
      const n = count(stripPhotoRefs(note));
      return { network, limit, unit, count: n, over: n > limit };
    });
}

module.exports = { MASTODON_LIMIT, MASTODON_KEEP, BLUESKY_LIMIT, graphemeCount, noteCounters };
