import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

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

describe("loading .env", () => {
  const dotenv = require("dotenv");
  const vitest = process.env.VITEST;

  afterEach(() => {
    process.env.VITEST = vitest;
    vi.restoreAllMocks();
  });

  it("skips dotenv under Vitest, so tests never read the developer's .env", () => {
    expect(process.env.VITEST).toBeTruthy();
    const load = vi.spyOn(dotenv, "config").mockReturnValue({ parsed: {} });
    loadConfig();
    expect(load).not.toHaveBeenCalled();
  });

  it("calls dotenv outside Vitest", () => {
    delete process.env.VITEST;
    const load = vi.spyOn(dotenv, "config").mockReturnValue({ parsed: {} });
    loadConfig();
    expect(load).toHaveBeenCalledOnce();
  });

  it("still reads .env from the working directory when the app runs (npm start)", () => {
    const dir = mkdtempSync(join(tmpdir(), "homepost-config-"));
    try {
      writeFileSync(join(dir, ".env"), "COMMIT_SHA=from-dotenv\n");
      const env = { ...process.env };
      delete env.VITEST;
      delete env.COMMIT_SHA;
      const out = execFileSync(
        process.execPath,
        ["-e", `process.stdout.write(require(${JSON.stringify(configPath)}).commit_sha)`],
        { cwd: dir, env, encoding: "utf8" },
      );
      expect(out).toBe("from-dotenv");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("config.data_dir", () => {
  const originalDir = process.env.HOMEPOST_DATA_DIR;
  afterEach(() => {
    if (originalDir === undefined) delete process.env.HOMEPOST_DATA_DIR;
    else process.env.HOMEPOST_DATA_DIR = originalDir;
  });

  it("defaults to .homepost-data in the repo", () => {
    delete process.env.HOMEPOST_DATA_DIR;
    expect(loadConfig().data_dir).toBe(join(import.meta.dirname, ".homepost-data"));
  });

  it("reads HOMEPOST_DATA_DIR as an absolute path", () => {
    process.env.HOMEPOST_DATA_DIR = "some/data";
    expect(loadConfig().data_dir).toBe(join(process.cwd(), "some/data"));
  });
});

describe("config.host", () => {
  const originalHost = process.env.HOST;
  const originalEnv = process.env.NODE_ENV;
  afterEach(() => {
    for (const [name, value] of [
      ["HOST", originalHost],
      ["NODE_ENV", originalEnv],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("defaults to 127.0.0.1 outside production, since the data folder holds credentials", () => {
    delete process.env.HOST;
    process.env.NODE_ENV = "development";
    expect(loadConfig().host).toBe("127.0.0.1");
  });

  it("defaults to every interface in production", () => {
    delete process.env.HOST;
    process.env.NODE_ENV = "production";
    expect(loadConfig().host).toBe("");
  });

  it("reads HOST", () => {
    process.env.HOST = " 0.0.0.0 ";
    process.env.NODE_ENV = "development";
    expect(loadConfig().host).toBe("0.0.0.0");
  });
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
