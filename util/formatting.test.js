import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  formatTitle,
  createDatePath,
  formatTags,
  timeSlug,
  noteSlug,
  noteExcerpt,
} = require("./formatting");

describe("noteSlug", () => {
  const date = new Date(2026, 0, 5, 9, 3, 7);

  it("comes from the title when there is one, without the time", () => {
    expect(noteSlug("Hello World", "Some note", date)).toBe("hello-world");
  });

  it("comes from up to 6 words of an untitled note, with the time appended", () => {
    expect(noteSlug("", "  Coffee first, then code. Then more coffee!\nAnd lunch", date)).toBe(
      "coffee-first-then-code-then-more-090307",
    );
    expect(noteSlug("", "Don't stop", date)).toBe("dont-stop-090307");
    expect(noteSlug("   ", "Hi", date)).toBe("hi-090307");
    expect(noteSlug(undefined, "Hi", date)).toBe("hi-090307");
  });

  it("is the time alone when the words give no slug", () => {
    expect(noteSlug("", "🎉 🎉 !!!", date)).toBe("090307");
    expect(noteSlug("", "", date)).toBe("090307");
  });

  it("differs for the same opening words a second later, so nothing is overwritten", () => {
    const later = new Date(2026, 0, 5, 9, 3, 8);
    expect(noteSlug("", "Good morning", later)).not.toBe(noteSlug("", "Good morning", date));
  });

  it.each(["!!!", "..", "🙂", "—", "   "])(
    "treats the title %j, which gives no slug, as untitled",
    (title) => {
      const slug = noteSlug(title, "Good morning", date);
      expect(slug).toMatch(/^[\p{L}\p{N}-]+$/u);
      expect(slug).toBe("good-morning-090307");
      expect(noteSlug(title, "", date)).toBe("090307");
      expect(noteSlug(title, "", date)).toMatch(/^[\p{L}\p{N}-]+$/u);
    },
  );

  it("gives two titles with no slug on the same day different slugs at different times", () => {
    const later = new Date(2026, 0, 5, 14, 30, 0);
    expect(noteSlug("!!!", "", date)).not.toBe(noteSlug("🙂", "", later));
    expect(noteSlug("!!!", "Hi", date)).not.toBe(noteSlug("🙂", "Hi", later));
  });

  it("keeps the slug a title already gives", () => {
    expect(noteSlug("Hello, World!", "x", date)).toBe("hello-world");
    expect(noteSlug("🙂 Café", "x", date)).toBe("café");
    expect(noteSlug("2026", "x", date)).toBe("2026");
  });

  it("pads the time to HHmmss", () => {
    expect(timeSlug(new Date(2026, 0, 5, 0, 0, 0))).toBe("000000");
    expect(timeSlug(new Date(2026, 0, 5, 23, 59, 59))).toBe("235959");
  });
});

describe("formatTitle", () => {
  it("lowercases and joins words with dashes", () => {
    expect(formatTitle("Hello World")).toBe("hello-world");
  });

  it("drops apostrophes instead of turning them into dashes", () => {
    expect(formatTitle("Don't stop")).toBe("dont-stop");
    expect(formatTitle("It's the user's note")).toBe("its-the-users-note");
  });

  it("collapses runs of symbols into one dash", () => {
    expect(formatTitle("C++ & Rust!")).toBe("c-rust");
    expect(formatTitle("100% done (really)")).toBe("100-done-really");
  });

  it("replaces / and . with dashes", () => {
    expect(formatTitle("Node.js/Express 4.21")).toBe("node-js-express-4-21");
    expect(formatTitle("../etc/passwd")).toBe("etc-passwd");
  });

  it("keeps non-Latin letters", () => {
    expect(formatTitle("Καλημέρα κόσμε")).toBe("καλημέρα-κόσμε");
    expect(formatTitle("Привет мир")).toBe("привет-мир");
    expect(formatTitle("日本語 ノート")).toBe("日本語-ノート");
  });

  it("trims leading and trailing dashes", () => {
    expect(formatTitle("  --Hello--  ")).toBe("hello");
    expect(formatTitle("...hi!!!")).toBe("hi");
    expect(formatTitle("-")).toBe("");
    expect(formatTitle("")).toBe("");
    expect(formatTitle("a-b")).toBe("a-b");
  });

  it("handles a long run of dashes in linear time", () => {
    const dashes = "-".repeat(100_000);
    const started = performance.now();
    expect(formatTitle(dashes)).toBe("");
    expect(formatTitle(`${dashes}a${dashes}`)).toBe("a");
    expect(formatTitle(`a${dashes}`)).toBe("a");
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe("createDatePath", () => {
  it("zero-pads single-digit months and days", () => {
    expect(createDatePath(new Date(2026, 0, 5))).toBe("2026/01/05");
  });

  it("leaves two-digit months and days alone", () => {
    expect(createDatePath(new Date(2026, 11, 22))).toBe("2026/12/22");
    expect(createDatePath(new Date(2026, 9, 10))).toBe("2026/10/10");
  });
});

describe("formatTags", () => {
  it("splits on any whitespace and drops empty entries", () => {
    expect(formatTags("  hugo   notes\tweb\n mastodon  ")).toEqual([
      "hugo",
      "notes",
      "web",
      "mastodon",
    ]);
  });

  it("returns no tags for empty or blank input", () => {
    expect(formatTags("")).toEqual([]);
    expect(formatTags("   ")).toEqual([]);
  });

  it("drops tags with no letter or digit and keeps the rest as they are", () => {
    expect(formatTags("🎉 --- # 🎉party 日本 c++")).toEqual(["🎉party", "日本", "c++"]);
  });

  it("returns no tags when every tag is dropped", () => {
    expect(formatTags("🎉 --- #")).toEqual([]);
  });
});

describe("noteExcerpt", () => {
  it("keeps plain text with no full stop as it is", () => {
    expect(noteExcerpt("Just a quick thought")).toBe("Just a quick thought");
  });

  it("keeps the first sentence, ending in . ! or ?", () => {
    expect(noteExcerpt("First one. Second one.")).toBe("First one.");
    expect(noteExcerpt("Wow! That worked.")).toBe("Wow!");
    expect(noteExcerpt("Really?! Yes.")).toBe("Really?!");
    expect(noteExcerpt("Only one.")).toBe("Only one.");
    expect(noteExcerpt("Line one.\nLine two.")).toBe("Line one.");
  });

  it("doesn't end a sentence at a dot inside a URL or a number", () => {
    expect(noteExcerpt("I moved to example.com today. More soon.")).toBe(
      "I moved to example.com today.",
    );
    expect(noteExcerpt("See https://example.com/a.b for v1.2 notes")).toBe(
      "See https://example.com/a.b for v1.2 notes",
    );
  });

  it("cuts a long text at a word boundary, at most 160 characters with …", () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    expect(words.length).toBeGreaterThan(400);
    const excerpt = noteExcerpt(words);
    expect(excerpt.length).toBeLessThanOrEqual(160);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(words.startsWith(excerpt.slice(0, -1))).toBe(true);
    expect(words[excerpt.length - 1]).toBe(" ");
    // A long first sentence is cut too
    expect(noteExcerpt(`${words}. Next.`)).toBe(excerpt);
    // Exactly 160 is kept whole
    const exact = "a".repeat(160);
    expect(noteExcerpt(exact)).toBe(exact);
    // One long word is cut where it has to be
    expect(noteExcerpt("a".repeat(400))).toBe(`${"a".repeat(159)}…`);
  });

  it("reduces links to their text and removes images, photo references and HTML", () => {
    expect(noteExcerpt("Read [my post](https://example.com/a.b) now. Then more.")).toBe(
      "Read my post now.",
    );
    expect(
      noteExcerpt('![A cat](photo:1) Look at <b>this</b> cat.\n\n![](/images/a.jpg "x")'),
    ).toBe("Look at this cat.");
    expect(noteExcerpt("Before ![alt](photo:2) after")).toBe("Before after");
  });

  it("removes heading, quote and emphasis markers but keeps _ inside words", () => {
    expect(noteExcerpt("# Big news\n\nThis is **very** _good_ and ~~bad~~ `code`.")).toBe(
      "Big news This is very good and bad code.",
    );
    expect(noteExcerpt("> Quoted *line* here")).toBe("Quoted line here");
    expect(noteExcerpt("Set snake_case_name now")).toBe("Set snake_case_name now");
  });

  it("collapses whitespace", () => {
    expect(noteExcerpt("  lots\n\n of \t  space  ")).toBe("lots of space");
  });

  it("keeps emoji whole, counting them as one character", () => {
    expect(noteExcerpt("Party time 🎉! More later.")).toBe("Party time 🎉!");
    const emoji = "🎉".repeat(200);
    expect(noteExcerpt(emoji)).toBe(`${"🎉".repeat(159)}…`);
  });

  it("gives an empty string for a note with only photos, or nothing", () => {
    expect(noteExcerpt("![A](photo:1)\n\n![B](photo:2)")).toBe("");
    expect(noteExcerpt('![A](/images/a.jpg "A")')).toBe("");
    expect(noteExcerpt("")).toBe("");
    expect(noteExcerpt(undefined)).toBe("");
  });
});
