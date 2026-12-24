import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { formatTitle, createDatePath, formatTags, timeSlug, noteSlug } = require("./formatting");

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
