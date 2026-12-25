import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { listMigrations, migrate } from "./migrate.js";
import { createSessionStore } from "../auth/session.js";

async function tempDir(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "migrations-"));
  for (const [name, sql] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), sql);
  }
  return dir;
}

// Records queries and answers schema_migrations lookups with the given names
function fakeClient(done = [], failOn) {
  const queries = [];
  return {
    queries,
    async query(sql) {
      queries.push(sql.trim());
      if (failOn && sql.includes(failOn)) throw new Error("boom");
      if (sql.startsWith("SELECT name FROM schema_migrations")) {
        return { rows: done.map((name) => ({ name })) };
      }
      return { rows: [] };
    },
  };
}

describe("listMigrations", () => {
  it("lists only .sql files, in name order", async () => {
    const dir = await tempDir({ "002_b.sql": "", "001_a.sql": "", "README.md": "" });
    expect(await listMigrations(dir)).toEqual(["001_a.sql", "002_b.sql"]);
  });

  it("includes the initial migration", async () => {
    expect(await listMigrations()).toContain("001_initial.sql");
  });

  it("includes the site generator migration", async () => {
    expect(await listMigrations()).toContain("009_generator.sql");
  });

  it("includes the photo folder migration", async () => {
    expect(await listMigrations()).toContain("010_image_settings.sql");
  });

  it("includes the Eleventy generator migration", async () => {
    expect(await listMigrations()).toContain("012_eleventy_generator.sql");
    expect(await listMigrations()).toContain("013_site_skips_drafts.sql");
    expect(await listMigrations()).toContain("014_front_matter_keys.sql");
    expect(await listMigrations()).toContain("015_description_key.sql");
  });

  it("includes the Hexo generator migration", async () => {
    expect(await listMigrations()).toContain("016_hexo_generator.sql");
  });

  it("includes the Zola generator migration", async () => {
    expect(await listMigrations()).toContain("017_zola_generator.sql");
  });

  it("includes the required keys migration", async () => {
    expect(await listMigrations()).toContain("018_required_keys.sql");
  });

  it("includes the Astro generator migration", async () => {
    expect(await listMigrations()).toContain("019_astro_generator.sql");
  });
});

describe("migrate (without a database)", () => {
  it("runs only pending migrations, each in a transaction, under the advisory lock", async () => {
    const dir = await tempDir({ "001_a.sql": "SELECT 'a'", "002_b.sql": "SELECT 'b'" });
    const client = fakeClient(["001_a.sql"]);

    expect(await migrate(client, { dir })).toEqual(["002_b.sql"]);
    expect(client.queries).not.toContain("SELECT 'a'");
    const b = client.queries.indexOf("SELECT 'b'");
    expect(client.queries[b - 1]).toBe("BEGIN");
    expect(client.queries[b + 2]).toBe("COMMIT");
    expect(client.queries[0]).toMatch(/pg_advisory_lock/);
    expect(client.queries.at(-1)).toMatch(/pg_advisory_unlock/);
  });

  it("rolls back a failing migration, names it, and still releases the lock", async () => {
    const dir = await tempDir({ "001_bad.sql": "SELECT broken" });
    const client = fakeClient([], "SELECT broken");

    await expect(migrate(client, { dir })).rejects.toThrow("Migration 001_bad.sql failed: boom");
    expect(client.queries).toContain("ROLLBACK");
    expect(client.queries).not.toContain("COMMIT");
    expect(client.queries.at(-1)).toMatch(/pg_advisory_unlock/);
  });
});

// Runs against a real Postgres when TEST_DATABASE_URL is set (npm run db:up locally, a service in CI).
// Everything happens in a throwaway schema, so it never touches the app's own tables.
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("migrate (against Postgres)", () => {
  const schema = `test_${process.pid}_${Date.now()}`;
  let admin;
  let pool;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  async function withClient(fn) {
    const client = await pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  it("applies the migrations once, then has nothing left to do", async () => {
    expect(await withClient((client) => migrate(client))).toContain("001_initial.sql");
    expect(await withClient((client) => migrate(client))).toEqual([]);

    const { rows } = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1",
      [schema],
    );
    expect(rows.map((row) => row.table_name)).toEqual([
      "bluesky_connections",
      "bluesky_oauth_states",
      "mastodon_apps",
      "mastodon_connections",
      "schema_migrations",
      "secrets",
      "session",
      "settings",
      "user_keys",
      "users",
    ]);
  });

  it("keeps github_user_id unique and gives settings their defaults", async () => {
    const {
      rows: [user],
    } = await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES (42, 'octocat') RETURNING id, created_at",
    );
    expect(user.created_at).toBeInstanceOf(Date);
    await expect(
      pool.query("INSERT INTO users (github_user_id, github_login) VALUES (42, 'other')"),
    ).rejects.toThrow(/unique/);

    const {
      rows: [settings],
    } = await pool.query("INSERT INTO settings (user_id) VALUES ($1) RETURNING *", [user.id]);
    expect(settings).toMatchObject({
      content_dir: "content/notes",
      path_template: null,
      generator: null,
      image_dir: null,
      image_url: null,
      front_matter: "toml",
      draft: false,
      ai_model: null,
      blog_description: null,
      description_key: null,
      required_keys: null,
    });

    // The description key is NULL (none) or one of the offered names
    await expect(
      pool.query("UPDATE settings SET description_key = 'blurb' WHERE user_id = $1", [user.id]),
    ).rejects.toThrow(/check constraint/);
    for (const key of ["description", "summary", "excerpt"]) {
      await pool.query("UPDATE settings SET description_key = $2 WHERE user_id = $1", [
        user.id,
        key,
      ]);
    }

    await expect(
      pool.query("UPDATE settings SET front_matter = 'json' WHERE user_id = $1", [user.id]),
    ).rejects.toThrow(/check constraint/);
    await pool.query("UPDATE settings SET front_matter = 'yaml' WHERE user_id = $1", [user.id]);
    await expect(
      pool.query("UPDATE settings SET generator = 'gatsby' WHERE user_id = $1", [user.id]),
    ).rejects.toThrow(/check constraint/);
    await expect(
      pool.query("UPDATE settings SET image_key = 'hero image' WHERE user_id = $1", [user.id]),
    ).rejects.toThrow(/check constraint/);
    await pool.query(
      "UPDATE settings SET generator = 'astro', image_key = 'heroImage' WHERE user_id = $1",
      [user.id],
    );
    await pool.query("UPDATE settings SET generator = 'jekyll' WHERE user_id = $1", [user.id]);
    await pool.query("UPDATE settings SET generator = 'eleventy' WHERE user_id = $1", [user.id]);
    await pool.query(
      "UPDATE settings SET generator = 'hexo', hexo_deploys = true WHERE user_id = $1",
      [user.id],
    );
    await pool.query("UPDATE settings SET generator = 'zola' WHERE user_id = $1", [user.id]);
    // The required keys are a JSON object, read back parsed
    await pool.query("UPDATE settings SET required_keys = $2::jsonb WHERE user_id = $1", [
      user.id,
      JSON.stringify({ source: "posts", keys: [{ key: "title" }] }),
    ]);
    const {
      rows: [saved],
    } = await pool.query("SELECT required_keys FROM settings WHERE user_id = $1", [user.id]);
    expect(saved.required_keys).toEqual({ source: "posts", keys: [{ key: "title" }] });
    const {
      rows: [checks],
    } = await pool.query(
      "SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'settings'::regclass AND conname LIKE 'settings_generator%'",
    );
    expect(checks.n).toBe(1);

    await pool.query("DELETE FROM users WHERE id = $1", [user.id]);
    const { rowCount } = await pool.query("SELECT 1 FROM settings WHERE user_id = $1", [user.id]);
    expect(rowCount).toBe(0);
  });

  it("stores sessions in the migrated session table", async () => {
    const store = createSessionStore(pool);
    const call = (method, ...args) =>
      new Promise((resolve, reject) =>
        store[method](...args, (err, value) => (err ? reject(err) : resolve(value))),
      );
    try {
      const sess = { cookie: { maxAge: 60_000 }, passport: { user: "someone" } };
      await call("set", "sid-1", sess);
      expect(await call("get", "sid-1")).toMatchObject({ passport: { user: "someone" } });
      await call("destroy", "sid-1");
      expect(await call("get", "sid-1")).toBeFalsy();
    } finally {
      store.close();
    }
  });
});
