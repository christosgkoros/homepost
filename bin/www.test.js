import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

// Smoke test of a fresh clone: the real bin/www, an empty environment (no .env, no VITEST, so
// config.js runs as under npm start) and a temporary data folder.
const require = createRequire(import.meta.url);
const { listMigrations } = require("../db/migrate.js");
const { openPGlite } = require("../db/pglite.js");

const www = path.join(import.meta.dirname, "www");
const OPEN_LINE = /^Open (http:\/\/127\.0\.0\.1:(\d+)) to set up Homepost$/m;

// Starts the server and resolves once it logs the address to open
// (the logged address is the one it listens on, so the first start shows the 127.0.0.1 default)
function start({ cwd, dataDir, env = {} }) {
  const child = spawn(process.execPath, [www], {
    cwd, //no .env here, so dotenv finds nothing
    env: { PATH: process.env.PATH, PORT: "0", HOMEPOST_DATA_DIR: dataDir, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const ready = new Promise((resolve, reject) => {
    const onData = (chunk) => {
      output += chunk;
      const match = output.match(OPEN_LINE);
      if (match) resolve({ url: match[1], port: Number(match[2]) });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    exited.then((code) =>
      reject(new Error(`bin/www exited (${code}) before listening:\n${output}`)),
    );
  });
  return {
    ready,
    output: () => output,
    async stop() {
      child.kill("SIGTERM"); //bin/www closes PGlite on SIGTERM, flushing its files
      await exited;
    },
  };
}

describe("bin/www on a fresh clone", () => {
  let parent;
  let cwd;
  let dataDir;

  beforeAll(() => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), "homepost-smoke-"));
    cwd = path.join(parent, "cwd");
    fs.mkdirSync(cwd);
    dataDir = path.join(parent, "data");
  });

  afterAll(() => {
    fs.rmSync(parent, { recursive: true, force: true });
  });

  it("starts with nothing set, sends / to /setup/local, migrates, and restarts on the same data", async () => {
    const first = start({ cwd, dataDir });
    try {
      const { url } = await first.ready;
      const res = await fetch(`${url}/`, { redirect: "manual" });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/setup/local");
      expect(first.output()).toContain("Created local secrets in");
      expect(first.output()).toContain(`Homepost data is in ${dataDir}`);
    } finally {
      await first.stop();
    }

    const secrets = fs.readFileSync(path.join(dataDir, "secrets.json"), "utf8");
    const db = await openPGlite(dataDir);
    try {
      const { rows } = await db.pool.query("SELECT name FROM schema_migrations ORDER BY name");
      expect(rows.map((row) => row.name)).toEqual(await listMigrations());
    } finally {
      await db.close();
    }

    // HOST=0.0.0.0 listens on every interface; the address to open stays 127.0.0.1 (Bluesky)
    const second = start({ cwd, dataDir, env: { HOST: "0.0.0.0" } });
    try {
      const { url } = await second.ready;
      const res = await fetch(`${url}/`, { redirect: "manual" });
      expect(res.headers.get("location")).toBe("/setup/local");
      expect(second.output()).toContain("Loaded local secrets from");
      expect(second.output()).not.toContain("Created local secrets");
    } finally {
      await second.stop();
    }
    expect(fs.readFileSync(path.join(dataDir, "secrets.json"), "utf8")).toBe(secrets);
  }, 120_000);
});
