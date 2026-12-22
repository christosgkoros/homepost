import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { parseRepo } = require("./github");

describe("parseRepo", () => {
  it.each([
    ["owner/repo"],
    ["owner/repo.git"],
    ["owner/repo/"],
    ["https://github.com/owner/repo"],
    ["https://github.com/owner/repo/"],
    ["https://github.com/owner/repo.git"],
    ["http://github.com/owner/repo"],
    ["github.com/owner/repo"],
    ["  owner/repo  "],
  ])("turns %j into owner/repo", (input) => {
    expect(parseRepo(input)).toBe("owner/repo");
  });

  it("returns an empty string when no repo is set", () => {
    expect(parseRepo(undefined)).toBe("");
    expect(parseRepo("")).toBe("");
  });
});
