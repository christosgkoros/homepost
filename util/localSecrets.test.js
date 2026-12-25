import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { ensureLocalSecrets } = require("./localSecrets.js");

const ENV_KEY = Buffer.alloc(32, 7).toString("base64");

describe("ensureLocalSecrets", () => {
  let parent;
  let dataDir;
  let file;

  beforeEach(() => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), "homepost-secrets-"));
    dataDir = path.join(parent, "data");
    file = path.join(dataDir, "secrets.json");
  });

  afterEach(() => {
    fs.rmSync(parent, { recursive: true, force: true });
  });

  function start(overrides = {}) {
    const config = { production: false, data_dir: dataDir, ...overrides };
    const logs = [];
    ensureLocalSecrets(config, { log: (line) => logs.push(line) });
    return { config, logs };
  }

  it("creates secrets.json (0600) on first start and reads the same values on the next", () => {
    const first = start();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700);
    expect(first.config.express_session_secret).toMatch(/^[\w-]{43}$/);
    expect(Buffer.from(first.config.local_master_key, "base64")).toHaveLength(32);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
      session_secret: first.config.express_session_secret,
      local_master_key: first.config.local_master_key,
    });

    const second = start();
    expect(second.config.express_session_secret).toBe(first.config.express_session_secret);
    expect(second.config.local_master_key).toBe(first.config.local_master_key);
    expect(fs.readdirSync(dataDir)).toEqual(["secrets.json"]);
  });

  it("logs that they were created or loaded, never the values", () => {
    const first = start();
    expect(first.logs).toEqual([expect.stringMatching(/^Created local secrets in /)]);
    const second = start();
    expect(second.logs).toEqual([`Loaded local secrets from ${file}`]);
    for (const line of [...first.logs, ...second.logs]) {
      expect(line).not.toContain(first.config.express_session_secret);
      expect(line).not.toContain(first.config.local_master_key);
    }
  });

  it("lets environment values win over the file", () => {
    const stored = start().config;
    const { config } = start({ express_session_secret: "from-env" });
    expect(config.express_session_secret).toBe("from-env");
    expect(config.local_master_key).toBe(stored.local_master_key);

    const both = start({ express_session_secret: "from-env", local_master_key: ENV_KEY });
    expect(both.config).toMatchObject({
      express_session_secret: "from-env",
      local_master_key: ENV_KEY,
    });
    expect(both.logs).toEqual([]);
  });

  it("does nothing when both are set, even with a broken file", () => {
    fs.mkdirSync(dataDir);
    fs.writeFileSync(file, "not json");
    expect(() => start({ express_session_secret: "s", local_master_key: ENV_KEY })).not.toThrow();
  });

  it("leaves the master key alone when KMS_KEY_NAME is set", () => {
    const { config } = start({ kms_key_name: "projects/p/locations/l/keyRings/r/cryptoKeys/k" });
    expect(config.local_master_key).toBeUndefined();
    expect(config.express_session_secret).toBeTruthy();
  });

  it("generates and reads nothing in production", () => {
    fs.mkdirSync(dataDir);
    fs.writeFileSync(file, JSON.stringify({ session_secret: "stored", local_master_key: ENV_KEY }));
    const { config, logs } = start({ production: true });
    expect(config.express_session_secret).toBeUndefined();
    expect(config.local_master_key).toBeUndefined();
    expect(logs).toEqual([]);

    fs.rmSync(dataDir, { recursive: true });
    start({ production: true });
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  it("adds a missing field to an existing file and keeps the other", () => {
    fs.mkdirSync(dataDir);
    fs.writeFileSync(file, JSON.stringify({ local_master_key: ENV_KEY }));
    const { config } = start();
    expect(config.local_master_key).toBe(ENV_KEY);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
      local_master_key: ENV_KEY,
      session_secret: config.express_session_secret,
    });
  });

  it.each([
    ["malformed JSON", '{"session_secret": "secret-value', /is not valid JSON/],
    ["not an object", "[]", /is not a JSON object/],
    ["a non-string value", '{"session_secret": 5}', /invalid session_secret/],
    ["a short master key", '{"local_master_key": "c2VjcmV0LXZhbHVl"}', /not 32 bytes/],
  ])("stops on %s, without replacing the file or showing its contents", (_, contents, message) => {
    fs.mkdirSync(dataDir);
    fs.writeFileSync(file, contents);
    let error;
    try {
      start();
    } catch (err) {
      error = err;
    }
    expect(error?.message).toMatch(message);
    expect(error.message).toContain(file);
    expect(error.message).toMatch(/can no longer be read/);
    expect(error.message).not.toContain("secret-value");
    expect(fs.readFileSync(file, "utf8")).toBe(contents);
  });

  it("stops when the file can't be read", () => {
    fs.mkdirSync(file, { recursive: true }); //a folder where the file should be: EISDIR
    expect(() => start()).toThrow(/could not be read \(EISDIR\)/);
    expect(fs.statSync(file).isDirectory()).toBe(true);
  });
});
