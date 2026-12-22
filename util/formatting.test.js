import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { formatTitle, createDatePath, formatTags } = require("./formatting");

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
});
