import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { commitInfo } = require("./version");

describe("commitInfo", () => {
  it("returns the short SHA and commit link for a full SHA", () => {
    const sha = "14215ca0123456789abcdef0123456789abcdef0";
    expect(commitInfo(sha)).toEqual({
      sha,
      short: "14215ca",
      url: `https://github.com/christosgkoros/hugo-note-taker/commit/${sha}`,
    });
  });

  it("accepts a 7 character SHA and trims whitespace", () => {
    expect(commitInfo(" 14215CA\n")).toMatchObject({ sha: "14215CA", short: "14215CA" });
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["too short", "14215c"],
    ["too long", "a".repeat(41)],
    ["not hex", "14215cz"],
    ["markup", '"><script>alert(1)</script>'],
    ["a path", "14215ca/../../evil"],
    ["not a string", 1421500],
  ])("returns null when %s", (_, value) => {
    expect(commitInfo(value)).toBeNull();
  });
});
