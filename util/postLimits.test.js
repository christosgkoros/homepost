import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  MASTODON_LIMIT,
  MASTODON_KEEP,
  BLUESKY_LIMIT,
  graphemeCount,
  noteCounters,
} = require("./postLimits");
const { TEXT_LIMIT, postRecord } = require("./bluesky/post");
const { mastodonTarget } = require("./social");

// The status util/social.js would send for this note, with no link
async function mastodonStatusFor(note) {
  let status;
  const client = {
    postStatus: async (instance, token, text) => {
      status = text;
      return { url: "https://m.example/1" };
    },
  };
  const target = mastodonTarget({
    instance: "https://m.example",
    getToken: async () => "t",
    client,
  });
  await target.post({ note }, "");
  return status;
}

const blueskyText = (note) => postRecord({ note, date: new Date(0) }, "").text;

describe("limits match the code that shortens posts", () => {
  it("uses the same Bluesky limit as util/bluesky/post.js", () => {
    expect(TEXT_LIMIT).toBe(BLUESKY_LIMIT);
    expect(BLUESKY_LIMIT).toBe(300);
  });

  it("posts a note of exactly the Mastodon limit whole and shortens one past it", async () => {
    const atLimit = "a".repeat(MASTODON_LIMIT);
    expect(await mastodonStatusFor(atLimit)).toBe(atLimit);
    const over = "a".repeat(MASTODON_LIMIT + 1);
    expect(await mastodonStatusFor(over)).toBe(`${"a".repeat(MASTODON_KEEP)}...`);
    expect(noteCounters(atLimit, ["Mastodon"])[0].over).toBe(false);
    expect(noteCounters(over, ["Mastodon"])[0].over).toBe(true);
  });

  it("posts a note of exactly the Bluesky limit whole and shortens one past it", () => {
    const atLimit = "👍🏽".repeat(BLUESKY_LIMIT);
    expect(blueskyText(atLimit)).toBe(atLimit);
    const over = "👍🏽".repeat(BLUESKY_LIMIT + 1);
    expect(blueskyText(over)).not.toBe(over);
    expect(noteCounters(atLimit, ["Bluesky"])[0]).toMatchObject({ count: 300, over: false });
    expect(noteCounters(over, ["Bluesky"])[0]).toMatchObject({ count: 301, over: true });
  });

  it("posts and counts the note without photo references on both networks", async () => {
    const note = `${"a".repeat(MASTODON_LIMIT)}\n\n![x](photo:1)`;
    expect(await mastodonStatusFor(note)).toBe("a".repeat(MASTODON_LIMIT));
    expect(blueskyText("Hi ![x](photo:2) there")).toBe("Hi there");
    expect(noteCounters(note, ["Mastodon"])[0]).toMatchObject({ count: 450, over: false });
  });
});

describe("noteCounters", () => {
  it("returns nothing with no network", () => {
    expect(noteCounters("hello", [])).toEqual([]);
  });

  it("counts Mastodon in UTF-16 characters and Bluesky in graphemes of the trimmed note", () => {
    expect(noteCounters("  👨‍👩‍👧 hi  ", ["Mastodon", "Bluesky"])).toEqual([
      { network: "Mastodon", limit: MASTODON_LIMIT, unit: "characters", count: 15, over: false },
      { network: "Bluesky", limit: BLUESKY_LIMIT, unit: "graphemes", count: 4, over: false },
    ]);
  });

  it("ignores unknown networks and a missing note", () => {
    expect(noteCounters(undefined, ["Bluesky", "Elsewhere"])).toEqual([
      { network: "Bluesky", limit: BLUESKY_LIMIT, unit: "graphemes", count: 0, over: false },
    ]);
  });

  it("counts the note without its photo references", () => {
    const counters = noteCounters("Hi.\n\n![a long alt text](photo:1)\n\nYo.", [
      "Mastodon",
      "Bluesky",
    ]);
    expect(counters.map(({ count }) => count)).toEqual([8, 8]);
  });

  it("counts an emoji as one grapheme", () => {
    expect(graphemeCount("🇬🇷👍🏽é")).toBe(3);
  });
});
