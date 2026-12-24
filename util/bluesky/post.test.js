import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  blueskyTarget,
  postRecord,
  linkFacets,
  truncateGraphemes,
  TEXT_LIMIT,
  IMAGE_MAX_BYTES,
} = require("./post");
const { PostError } = require("../postError");

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const LINK = "https://blog.example/notes/2026/12/22/hello-world/";
const DATE = new Date("2026-12-22T10:30:00.000Z");
const note = { title: "Hello world", note: "A note", date: DATE };

const graphemeCount = (text) =>
  Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)).length;

// The bytes a facet points at, decoded back to text
const sliceBytes = (text, { byteStart, byteEnd }) =>
  Buffer.from(text, "utf8").subarray(byteStart, byteEnd).toString("utf8");

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeSession(
  response = json({ uri: `at://${DID}/app.bsky.feed.post/3lrkey22`, cid: "c" }),
) {
  return { did: DID, fetchHandler: vi.fn(async () => response) };
}

describe("truncateGraphemes", () => {
  it("leaves short text alone", () => {
    expect(truncateGraphemes("short", 10)).toBe("short");
  });

  it("cuts on a grapheme boundary and adds an ellipsis", () => {
    // Each family emoji is one grapheme of several code points
    const text = "👨‍👩‍👧".repeat(5);
    const cut = truncateGraphemes(text, 3);
    expect(cut).toBe("👨‍👩‍👧👨‍👩‍👧…");
    expect(graphemeCount(cut)).toBe(3);
  });
});

describe("postRecord", () => {
  it("puts the link in a card with the title and the start of the note", () => {
    expect(postRecord(note, LINK)).toEqual({
      $type: "app.bsky.feed.post",
      text: "A note",
      createdAt: "2026-12-22T10:30:00.000Z",
      embed: {
        $type: "app.bsky.embed.external",
        external: { uri: LINK, title: "Hello world", description: "A note" },
      },
    });
  });

  it("uses the start of the note as the card title when the note is untitled", () => {
    const record = postRecord({ ...note, title: "", note: "x".repeat(150) }, LINK);
    expect(record.embed.external.title).toBe(`${"x".repeat(99)}…`);
    expect(record.embed.external.description).toBe("");
  });

  it("is plain text without an embed for a draft", () => {
    const record = postRecord(note, "");
    expect(record).toEqual({
      $type: "app.bsky.feed.post",
      text: "A note",
      createdAt: "2026-12-22T10:30:00.000Z",
    });
  });

  it("keeps the text within 300 graphemes, the link not counted", () => {
    const long = "e\u0301".repeat(400); // e + combining accent: one grapheme, two code points
    const { text, embed } = postRecord({ ...note, note: long }, LINK);
    expect(graphemeCount(text)).toBe(TEXT_LIMIT);
    expect(text.endsWith("…")).toBe(true);
    expect(text).not.toContain(LINK);
    expect(embed.external.uri).toBe(LINK);
  });

  it("does not cut a note of exactly 300 graphemes", () => {
    const exact = "🙂".repeat(TEXT_LIMIT);
    expect(postRecord({ ...note, note: exact }, LINK).text).toBe(exact);
  });

  it("leaves photo references out of the text and the card", () => {
    const record = postRecord({ ...note, note: "![a](photo:1)\n\nA note\n\n![b](photo:2)" }, LINK);
    expect(record.text).toBe("A note");
    expect(record.embed.external.description).toBe("A note");
  });

  it("embeds images instead of the link card", () => {
    const blob = { $type: "blob", ref: { $link: "bafk" }, mimeType: "image/png", size: 3 };
    const record = postRecord(note, LINK, { images: [{ alt: "A cat", blob }] });
    expect(record.embed).toEqual({
      $type: "app.bsky.embed.images",
      images: [{ alt: "A cat", image: blob }],
    });
    expect(postRecord(note, LINK, { images: [] }).embed.$type).toBe("app.bsky.embed.external");
  });

  it("sets langs only when given", () => {
    expect(postRecord(note, LINK)).not.toHaveProperty("langs");
    expect(postRecord(note, LINK, { langs: [] })).not.toHaveProperty("langs");
    expect(postRecord(note, LINK, { langs: ["el"] }).langs).toEqual(["el"]);
  });
});

describe("linkFacets", () => {
  it("has none for text without links", () => {
    expect(linkFacets("Καλημέρα 🌞")).toEqual([]);
  });

  it("uses UTF-8 byte offsets after emoji and non-Latin text", () => {
    const text = "Καλημέρα 🌞 see https://example.com/a?b=1, and 日本 http://例え.jp/パス.";
    const facets = linkFacets(text);
    expect(facets.map((f) => f.features[0].uri)).toEqual([
      "https://example.com/a?b=1",
      "http://例え.jp/パス",
    ]);
    for (const facet of facets) {
      expect(facet.features[0].$type).toBe("app.bsky.richtext.facet#link");
      expect(sliceBytes(text, facet.index)).toBe(facet.features[0].uri);
    }
    // "Καλημέρα " is 17 bytes (8 Greek letters × 2 + space), "🌞 " 5, "see " 4
    expect(facets[0].index).toEqual({ byteStart: 26, byteEnd: 51 });
  });

  it("are added to the record for URLs left in the note", () => {
    const record = postRecord({ ...note, note: "Read 🧵 https://example.com/x" }, LINK);
    expect(record.facets).toHaveLength(1);
    expect(sliceBytes(record.text, record.facets[0].index)).toBe("https://example.com/x");
  });
});

describe("blueskyTarget", () => {
  it("creates the post record on the user's PDS and returns its bsky.app URL", async () => {
    const session = fakeSession();
    const target = blueskyTarget({ getSession: async () => session });
    const { signal } = new AbortController();

    expect(target.network).toBe("Bluesky");
    expect(await target.post(note, LINK, { signal })).toBe(
      `https://bsky.app/profile/${encodeURIComponent(DID)}/post/3lrkey22`,
    );
    const [path, init] = session.fetchHandler.mock.calls[0];
    expect(path).toBe("/xrpc/com.atproto.repo.createRecord");
    expect(init.method).toBe("POST");
    expect(init.signal).toBe(signal);
    const body = JSON.parse(init.body);
    expect(body).toEqual({
      repo: DID,
      collection: "app.bsky.feed.post",
      record: postRecord(note, LINK),
    });
  });

  it("asks the user to reconnect when there is no session any more", async () => {
    const target = blueskyTarget({ getSession: async () => null });
    const rejection = target.post(note, LINK);
    await expect(rejection).rejects.toThrow(PostError);
    await expect(rejection).rejects.toThrow("Reconnect Bluesky");
  });

  it("asks the user to reconnect when the PDS refuses the token", async () => {
    const session = fakeSession(json({ error: "InvalidToken", message: "secret" }, 401));
    const rejection = blueskyTarget({ getSession: async () => session }).post(note, LINK);
    await expect(rejection).rejects.toThrow("Reconnect Bluesky");
  });

  it("shows only the HTTP status for other failures", async () => {
    const session = fakeSession(json({ error: "InternalServerError", message: "body" }, 500));
    const rejection = blueskyTarget({ getSession: async () => session }).post(note, LINK);
    await expect(rejection).rejects.toThrow(/^HTTP 500$/);
  });

  describe("with photos", () => {
    const POST_URL = `https://bsky.app/profile/${encodeURIComponent(DID)}/post/3lrkey22`;
    const blobFor = (n) => ({
      $type: "blob",
      ref: { $link: `bafk${n}` },
      mimeType: "image/jpeg",
      size: n,
    });
    const photo = (n, alt = `Photo ${n}`, size = 10) => ({
      bytes: Buffer.alloc(size, n),
      type: n % 2 ? "image/jpeg" : "image/png",
      alt,
    });

    // A session whose uploads answer with upload(path's call number) and whose createRecord succeeds
    function photoSession(upload = (n) => json({ blob: blobFor(n) })) {
      let uploads = 0;
      return {
        did: DID,
        fetchHandler: vi.fn(async (path) =>
          path === "/xrpc/com.atproto.repo.uploadBlob"
            ? upload(++uploads)
            : json({ uri: `at://${DID}/app.bsky.feed.post/3lrkey22` }),
        ),
      };
    }
    const callsTo = (session, path) => session.fetchHandler.mock.calls.filter(([p]) => p === path);
    const recordOf = (session) =>
      JSON.parse(callsTo(session, "/xrpc/com.atproto.repo.createRecord")[0][1].body).record;

    it("uploads each photo and embeds them with their alt text instead of the link card", async () => {
      const session = photoSession();
      const target = blueskyTarget({ getSession: async () => session });
      const { signal } = new AbortController();
      const photos = [photo(1, " Waves at sunset "), photo(2, "")];

      expect(await target.post(note, LINK, { signal, photos })).toBe(POST_URL);
      const uploads = callsTo(session, "/xrpc/com.atproto.repo.uploadBlob");
      expect(uploads).toHaveLength(2);
      expect(uploads[0][1]).toMatchObject({ method: "POST", signal, body: photos[0].bytes });
      expect(uploads[0][1].headers).toEqual({ "content-type": "image/jpeg" });
      expect(uploads[1][1].headers).toEqual({ "content-type": "image/png" });
      expect(recordOf(session).embed).toEqual({
        $type: "app.bsky.embed.images",
        images: [
          { alt: "Waves at sunset", image: blobFor(1) },
          { alt: "", image: blobFor(2) },
        ],
      });
    });

    it("leaves out a photo over Bluesky's size limit and says so", async () => {
      const session = photoSession();
      const target = blueskyTarget({ getSession: async () => session });
      const photos = [photo(1, "Big", IMAGE_MAX_BYTES + 1), photo(2, "Small", IMAGE_MAX_BYTES)];

      expect(await target.post(note, LINK, { photos })).toEqual({
        url: POST_URL,
        notes: ["Left out 1 photo over Bluesky's 1 MB limit"],
      });
      const uploads = callsTo(session, "/xrpc/com.atproto.repo.uploadBlob");
      expect(uploads).toHaveLength(1);
      expect(uploads[0][1].body).toBe(photos[1].bytes);
      expect(recordOf(session).embed.images).toEqual([{ alt: "Small", image: blobFor(1) }]);
    });

    it("keeps the link card when every photo is over the limit", async () => {
      const session = photoSession();
      const photos = [photo(1, "Big", IMAGE_MAX_BYTES + 1), photo(2, "Big", IMAGE_MAX_BYTES + 1)];
      const result = await blueskyTarget({ getSession: async () => session }).post(note, LINK, {
        photos,
      });
      expect(result.notes).toEqual(["Left out 2 photos over Bluesky's 1 MB limit"]);
      expect(callsTo(session, "/xrpc/com.atproto.repo.uploadBlob")).toHaveLength(0);
      expect(recordOf(session).embed.$type).toBe("app.bsky.embed.external");
    });

    it("embeds at most 4 photos", async () => {
      const session = photoSession();
      const photos = [1, 2, 3, 4, 5].map((n) => photo(n));
      const result = await blueskyTarget({ getSession: async () => session }).post(note, LINK, {
        photos,
      });
      expect(result.notes).toEqual(["Left out 1 photo: Bluesky takes 4"]);
      expect(recordOf(session).embed.images).toHaveLength(4);
    });

    it("shares the text with the link card when an upload fails, and says so", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const session = photoSession((n) =>
        n === 2
          ? json({ error: "InternalServerError", message: "secret" }, 500)
          : json({ blob: blobFor(n) }),
      );
      const result = await blueskyTarget({ getSession: async () => session }).post(note, LINK, {
        photos: [photo(1), photo(2)],
      });
      expect(result).toEqual({ url: POST_URL, notes: ["Shared without photos: an upload failed"] });
      expect(recordOf(session)).toEqual(postRecord(note, LINK));
      expect(errors.mock.calls.flat().join(" ")).not.toContain("secret");
      errors.mockRestore();
    });

    it("suggests reconnecting when uploads are refused (a grant without blob uploads)", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const session = photoSession(() => json({ error: "InsufficientScope" }, 403));
      const result = await blueskyTarget({ getSession: async () => session }).post(note, LINK, {
        photos: [photo(1)],
      });
      expect(result.notes).toEqual([
        "Shared without photos: an upload failed. Reconnect Bluesky on Settings to fix it",
      ]);
      expect(recordOf(session).embed.$type).toBe("app.bsky.embed.external");
      vi.restoreAllMocks();
    });

    it("shares the text when an upload throws", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const session = photoSession(() => {
        throw new TypeError("fetch failed");
      });
      const result = await blueskyTarget({ getSession: async () => session }).post(note, LINK, {
        photos: [photo(1)],
      });
      expect(result.notes).toEqual(["Shared without photos: an upload failed"]);
      expect(recordOf(session)).toEqual(postRecord(note, LINK));
      vi.restoreAllMocks();
    });
  });

  it("returns no URL when the PDS answers with an odd record URI", async () => {
    const session = fakeSession(json({ uri: "at://x/y/<script>" }));
    expect(await blueskyTarget({ getSession: async () => session }).post(note, LINK)).toBe(
      undefined,
    );
  });
});
