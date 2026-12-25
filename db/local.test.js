import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { listMigrations } from "./migrate.js";
import { createSessionStore } from "../auth/session.js";

// Through require, as app.js loads them, so local.js and the test share one db/pool.js
const require = createRequire(import.meta.url);
const { usesLocalDatabase, openLocalDatabase } = require("./local.js");
const { getPool } = require("./pool.js");

const run = promisify(execFile);
const root = path.join(import.meta.dirname, "..");

describe("usesLocalDatabase", () => {
  it("is on only when DATABASE_URL is empty and not in production", () => {
    expect(usesLocalDatabase({ database_url: undefined, production: false })).toBe(true);
    expect(usesLocalDatabase({ database_url: "", production: false })).toBe(true);
    expect(usesLocalDatabase({ database_url: "postgres://h/db", production: false })).toBe(false);
    expect(usesLocalDatabase({ database_url: undefined, production: true })).toBe(false);
    expect(usesLocalDatabase({ database_url: "postgres://h/db", production: true })).toBe(false);
  });
});

function sessionCall(store, method, ...args) {
  return new Promise((resolve, reject) =>
    store[method](...args, (err, value) => (err ? reject(err) : resolve(value))),
  );
}

describe("openLocalDatabase", () => {
  let parent;
  let dataDir;

  beforeAll(() => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), "homepost-local-"));
    dataDir = path.join(parent, "nested", "data");
  });

  afterAll(() => {
    fs.rmSync(parent, { recursive: true, force: true });
  });

  it("creates the data folder (0700), migrates, logs one line and keeps sessions across restarts", async () => {
    const logs = [];
    let db = await openLocalDatabase({ dataDir, log: (line) => logs.push(line) });
    try {
      expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700);
      expect(logs).toEqual([expect.stringContaining(dataDir)]);
      // The app's pool, for app.js and the session store
      expect(getPool(undefined)).toBe(db.pool);
      const { rows } = await db.pool.query("SELECT name FROM schema_migrations ORDER BY name");
      expect(rows.map((row) => row.name)).toEqual(await listMigrations());

      const store = createSessionStore(getPool(undefined));
      await sessionCall(store, "set", "sid-1", {
        cookie: { maxAge: 60_000 },
        passport: { user: "me" },
      });
    } finally {
      await db.close();
    }
    expect(getPool(undefined)).toBeNull();

    db = await openLocalDatabase({ dataDir });
    try {
      const store = createSessionStore(db.pool);
      expect(await sessionCall(store, "get", "sid-1")).toMatchObject({ passport: { user: "me" } });
      // Nothing left to migrate the second time
      const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM schema_migrations");
      expect(rows[0].n).toBe((await listMigrations()).length);
    } finally {
      await db.close();
    }
  }, 60_000);

  it("runs transactions on its single connection", async () => {
    const db = await openLocalDatabase({ dataDir });
    try {
      expect(db.pool.options.max).toBe(1);
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "INSERT INTO users (github_user_id, github_login) VALUES (77, 'rolled-back')",
        );
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
      const { rowCount } = await db.pool.query("SELECT 1 FROM users WHERE github_user_id = 77");
      expect(rowCount).toBe(0);
    } finally {
      await db.close();
    }
  }, 60_000);
});

// Starts bin/www with a preload that reports, at listen(), whether PGlite was loaded, then exits
describe("bin/www", () => {
  let dir;
  let preload;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "homepost-www-"));
    preload = path.join(dir, "report.js");
    fs.writeFileSync(
      preload,
      `const http = require("node:http");
http.Server.prototype.listen = function () {
  const pglite = Object.keys(require.cache).some((file) => file.includes("@electric-sql"));
  process.stdout.write("REPORT " + JSON.stringify({ pglite }) + "\\n");
  process.exit(0);
};
`,
    );
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function start(env) {
    const { stdout } = await run(process.execPath, ["-r", preload, path.join(root, "bin/www")], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        VITEST: "true", //config.js skips .env, as in the tests
        PORT: "0",
        SESSION_SECRET: "test",
        ...env,
      },
      timeout: 60_000,
    });
    const report = stdout.split("\n").find((line) => line.startsWith("REPORT "));
    return { stdout, report: JSON.parse(report.slice("REPORT ".length)) };
  }

  it("never loads PGlite in production, even without DATABASE_URL", async () => {
    const dataDir = path.join(dir, "prod-data");
    const { stdout, report } = await start({
      NODE_ENV: "production",
      KMS_KEY_NAME: "projects/p/locations/l/keyRings/r/cryptoKeys/k",
      HOMEPOST_DATA_DIR: dataDir,
    });
    expect(report.pglite).toBe(false);
    expect(fs.existsSync(dataDir)).toBe(false);
    expect(stdout).not.toContain("Homepost data");
  }, 60_000);

  it("opens the embedded Postgres before listening when DATABASE_URL is empty", async () => {
    const dataDir = path.join(dir, "local-data");
    const { stdout, report } = await start({
      LOCAL_MASTER_KEY: Buffer.alloc(32).toString("base64"),
      HOMEPOST_DATA_DIR: dataDir,
    });
    expect(report.pglite).toBe(true);
    expect(stdout.split("\n").filter((line) => line.includes("Homepost data"))).toEqual([
      expect.stringContaining(dataDir),
    ]);
    expect(fs.existsSync(dataDir)).toBe(true);
  }, 60_000);
});
