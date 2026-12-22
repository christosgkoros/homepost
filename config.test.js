import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const configPath = require.resolve("./config");
const original = process.env.COMMIT_SHA;

const loadConfig = () => {
  delete require.cache[configPath];
  return require("./config");
};

afterEach(() => {
  if (original === undefined) delete process.env.COMMIT_SHA;
  else process.env.COMMIT_SHA = original;
  delete require.cache[configPath];
});

describe("config.commit_sha", () => {
  it("reads COMMIT_SHA", () => {
    process.env.COMMIT_SHA = "14215ca";
    expect(loadConfig().commit_sha).toBe("14215ca");
  });

  it("is empty when COMMIT_SHA is empty", () => {
    process.env.COMMIT_SHA = "";
    expect(loadConfig().commit_sha).toBe("");
  });
});
