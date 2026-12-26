import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDatabase } from "./testDatabase.js";

// Every sql block of docs/operations.md, run in order against a migrated database, so a schema
// change that breaks the runbook fails here
const runbook = readFileSync(new URL("../docs/operations.md", import.meta.url), "utf8");
const blocks = [...runbook.matchAll(/^```sql\n([\s\S]*?)^```$/gm)].map((match) => match[1]);

const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

// psql-style placeholders: :'name' is a quoted string, :name a bare value
function fill(sql, values) {
  return sql
    .replace(/:'(\w+)'/g, (_, name) => {
      if (!(name in values)) throw new Error(`No value for :'${name}'`);
      return quote(values[name]);
    })
    .replace(/(?<!:):(\w+)/g, (_, name) => {
      if (!(name in values)) throw new Error(`No value for :${name}`);
      return String(values[name]);
    });
}

// The one block whose SQL contains every given fragment; a fragment starting with ! must be absent
function block(...fragments) {
  const found = blocks.filter((sql) =>
    fragments.every((f) => (f.startsWith("!") ? !sql.includes(f.slice(1)) : sql.includes(f))),
  );
  expect(found, `one block with ${fragments.join(", ")}`).toHaveLength(1);
  return found[0];
}

const SECRET_COLUMNS = [
  "ciphertext",
  "wrapped_key",
  "client_secret",
  "session_iv",
  "session_tag",
  "session_key_version",
  "bluesky_oauth_states",
  "user_keys",
];

describe("docs/operations.md", () => {
  it("has the runbook's queries", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(10);
  });

  it("never names a secret column", () => {
    for (const sql of blocks) {
      for (const column of SECRET_COLUMNS) expect(sql).not.toContain(column);
    }
  });

  it("wraps every write in BEGIN and COMMIT", () => {
    for (const sql of blocks.filter((s) => /\b(INSERT|UPDATE|DELETE)\b/.test(s))) {
      expect(sql.trimStart()).toMatch(/^BEGIN;/);
      expect(sql.trimEnd()).toMatch(/COMMIT;$/);
    }
  });
});

// Against TEST_DATABASE_URL's Postgres in a throwaway schema, or an in-memory PGlite without it
describe("docs/operations.md (against a database)", () => {
  let db;
  let pool;
  let userId;
  const values = { login: "Octocat", reason: "Spam", github_user_id: 999 };
  const run = async (sql, extra = {}) =>
    (await pool.query(fill(sql, { ...values, ...extra }))).rows;

  beforeAll(async () => {
    db = await openTestDatabase("operations");
    pool = db.pool;
    const { rows } = await pool.query(
      `INSERT INTO users (github_user_id, github_login, created_at)
       VALUES (583231, 'octocat', now() - interval '10 days'), (42, 'other', now() - interval '60 days')
       RETURNING id`,
    );
    userId = rows[0].id;
    const otherId = rows[1].id;
    await pool.query(
      `INSERT INTO settings (user_id, repo_full_name, installation_id, repo_last_used_at)
       VALUES ($1, 'octocat/blog', 1, now() - interval '2 days')`,
      [userId],
    );
    await pool.query(
      `INSERT INTO mastodon_connections (user_id, instance, account_handle, last_used_at)
       VALUES ($1, 'mastodon.example', '@octocat', now() - interval '1 day')`,
      [userId],
    );
    await pool.query(
      `INSERT INTO session (sid, sess, expire) VALUES
         ('a', $1, now() + interval '1 day'),
         ('b', $1, now() + interval '1 day'),
         ('c', $2, now() + interval '1 day')`,
      [
        JSON.stringify({ passport: { user: String(userId) } }),
        JSON.stringify({ passport: { user: String(otherId) } }),
      ],
    );
  });

  afterAll(async () => {
    await db?.close();
  });

  // For a login no one has, so the writes change nothing the tests below rely on
  it("runs every block", async () => {
    for (const sql of blocks) await run(sql, { login: "nobody" });
    await pool.query("DELETE FROM suspended_github_users");
  });

  it("counts users and recent sign-ups", async () => {
    const [row] = await run(block("FROM users;"));
    expect(row).toMatchObject({ users: "2", last_7_days: "0", last_30_days: "1" });
  });

  it("looks a user up by login, whatever its case", async () => {
    const [row] = await run(block("openrouter_connected"));
    expect(row).toMatchObject({
      id: userId,
      github_user_id: "583231",
      github_login: "octocat",
      repo_full_name: "octocat/blog",
      repo_set_up: true,
      mastodon_instance: "mastodon.example",
      mastodon_account: "@octocat",
      bluesky_handle: null,
      openrouter_connected: false,
      suspended: false,
    });
    expect(row.last_used_at.getTime()).toBeGreaterThan(Date.now() - 2 * 24 * 3600 * 1000);
  });

  it("suspends by login, lists, and lifts the suspension", async () => {
    await run(block("INSERT INTO suspended_github_users", "FROM users"));
    await run(block("INSERT INTO suspended_github_users", "FROM users"));
    expect(await run(block("ORDER BY suspended_at DESC"))).toMatchObject([
      { github_user_id: "583231", github_login: "octocat", reason: "Spam" },
    ]);
    expect((await run(block("openrouter_connected")))[0].suspended).toBe(true);

    await run(block("DELETE FROM suspended_github_users"));
    expect(await run(block("ORDER BY suspended_at DESC"))).toEqual([]);
  });

  it("suspends by GitHub id someone who never signed in", async () => {
    await run(block("VALUES (:github_user_id"), { login: "stranger" });
    expect(await run(block("ORDER BY suspended_at DESC"))).toMatchObject([
      { github_user_id: "999", github_login: "stranger" },
    ]);
    await pool.query("DELETE FROM suspended_github_users");
  });

  it("ends only that user's sessions", async () => {
    expect(await run(block("AS sessions"))).toEqual([{ sessions: "2" }]);
    await run(block("DELETE FROM session", "!DELETE FROM users"));
    expect(await run(block("AS sessions"))).toEqual([{ sessions: "0" }]);
    expect((await pool.query("SELECT sid FROM session")).rows).toEqual([{ sid: "c" }]);
    expect(await run(block("openrouter_connected"))).toHaveLength(1);
  });

  it("deletes the user's data and sessions but keeps a suspension", async () => {
    await pool.query("INSERT INTO session (sid, sess, expire) VALUES ('d', $1, now())", [
      JSON.stringify({ passport: { user: String(userId) } }),
    ]);
    await run(block("INSERT INTO suspended_github_users", "FROM users"));
    await run(block("DELETE FROM users"));

    const count = async (table) =>
      (await pool.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n;
    expect(await count("users")).toBe("1");
    expect(await count("settings")).toBe("0");
    expect(await count("mastodon_connections")).toBe("0");
    expect((await pool.query("SELECT sid FROM session")).rows).toEqual([{ sid: "c" }]);
    expect(await run(block("ORDER BY suspended_at DESC"))).toMatchObject([
      { github_user_id: "583231" },
    ]);
  });
});
