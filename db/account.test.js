import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createAccount } from "./account.js";
import { migrate } from "./migrate.js";

// A pool whose one client records queries and fails on any matching `failOn`
function fakePool(failOn) {
  const queries = [];
  let released = false;
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (failOn && sql.includes(failOn)) throw new Error("boom");
      return { rows: [] };
    },
    release: () => (released = true),
  };
  return { queries, released: () => released, connect: async () => client };
}

describe("createAccount (without a database)", () => {
  it("says deleting needs DATABASE_URL", async () => {
    await expect(createAccount(null).deleteUser("1")).rejects.toThrow("set DATABASE_URL");
  });

  it("deletes the sessions and the user in one transaction", async () => {
    const pool = fakePool();
    await createAccount(pool).deleteUser("7");
    expect(pool.queries.map((q) => q.sql.split(" ")[0])).toEqual([
      "BEGIN",
      "DELETE",
      "DELETE",
      "COMMIT",
    ]);
    expect(pool.queries[1]).toEqual({
      sql: "DELETE FROM session WHERE sess->'passport'->>'user' = $1",
      params: ["7"],
    });
    expect(pool.queries[2]).toEqual({ sql: "DELETE FROM users WHERE id = $1", params: ["7"] });
    expect(pool.released()).toBe(true);
  });

  it("rolls back and rethrows when a delete fails", async () => {
    const pool = fakePool("FROM users");
    await expect(createAccount(pool).deleteUser("7")).rejects.toThrow("boom");
    expect(pool.queries.at(-1).sql).toBe("ROLLBACK");
    expect(pool.released()).toBe(true);
  });
});

// Runs against a real Postgres when TEST_DATABASE_URL is set, in a throwaway schema
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("createAccount (against Postgres)", () => {
  const schema = `test_account_${process.pid}_${Date.now()}`;
  let admin;
  let pool;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    const client = await pool.connect();
    try {
      await migrate(client);
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  // A user with a row in every per-user table, and two sessions
  async function seedUser(githubUserId) {
    const { rows } = await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) RETURNING id",
      [githubUserId, `user-${githubUserId}`],
    );
    const id = String(rows[0].id);
    await pool.query("INSERT INTO settings (user_id, installation_id) VALUES ($1, 9)", [id]);
    await pool.query(
      "INSERT INTO user_keys (user_id, key_version, wrapped_key) VALUES ($1, 1, '\\x00')",
      [id],
    );
    for (const field of ["mastodon_token", "openrouter_key"]) {
      await pool.query(
        `INSERT INTO secrets (user_id, field, iv, ciphertext, tag, key_version)
         VALUES ($1, $2, $3, '\\x00', $4, 1)`,
        [id, field, Buffer.alloc(12), Buffer.alloc(16)],
      );
    }
    await pool.query(
      "INSERT INTO mastodon_connections (user_id, instance, account_handle) VALUES ($1, 'https://m.example', '@a@m.example')",
      [id],
    );
    for (const suffix of ["a", "b"]) {
      await pool.query(
        "INSERT INTO session (sid, sess, expire) VALUES ($1, $2, now() + interval '1 day')",
        [`${id}-${suffix}`, JSON.stringify({ cookie: {}, passport: { user: id } })],
      );
    }
    return id;
  }

  const TABLES = ["users", "settings", "user_keys", "secrets", "mastodon_connections"];

  async function rowsOf(id) {
    const counts = {};
    for (const table of TABLES) {
      const column = table === "users" ? "id" : "user_id";
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`,
        [id],
      );
      counts[table] = rows[0].n;
    }
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM session WHERE sess->'passport'->>'user' = $1",
      [id],
    );
    counts.session = rows[0].n;
    return counts;
  }

  it("cascades every foreign key to users", async () => {
    const { rows } = await pool.query(
      `SELECT conrelid::regclass::text AS tbl, confdeltype FROM pg_constraint
       WHERE contype = 'f' AND confrelid = 'users'::regclass`,
    );
    expect(rows.map((r) => r.tbl).sort()).toEqual(
      [
        "bluesky_connections",
        "bluesky_oauth_states",
        "mastodon_connections",
        "secrets",
        "settings",
        "user_keys",
      ].sort(),
    );
    expect(rows.every((r) => r.confdeltype === "c")).toBe(true);
  });

  it("deletes every row of the user and leaves another user's data untouched", async () => {
    const gone = await seedUser(101);
    const kept = await seedUser(102);
    const before = await rowsOf(kept);
    expect(Object.values(await rowsOf(gone)).every((n) => n > 0)).toBe(true);

    await createAccount(pool).deleteUser(gone);

    expect(await rowsOf(gone)).toEqual({
      users: 0,
      settings: 0,
      user_keys: 0,
      secrets: 0,
      mastodon_connections: 0,
      session: 0,
    });
    expect(await rowsOf(kept)).toEqual(before);
    expect(before.session).toBe(2);
  });

  it("deletes nothing when the transaction fails", async () => {
    const id = await seedUser(103);
    const before = await rowsOf(id);
    // A real client whose users delete fails after the sessions were deleted
    const failing = {
      connect: async () => {
        const client = await pool.connect();
        return {
          query: (sql, ...rest) =>
            sql.startsWith("DELETE FROM users")
              ? Promise.reject(new Error("boom"))
              : client.query(sql, ...rest),
          release: () => client.release(),
        };
      },
    };
    await expect(createAccount(failing).deleteUser(id)).rejects.toThrow("boom");
    expect(await rowsOf(id)).toEqual(before);
  });
});
