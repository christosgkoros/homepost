import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createUsers } from "./users.js";
import { migrate } from "./migrate.js";

describe("createUsers (without a database)", () => {
  it("says sign-in needs DATABASE_URL", async () => {
    const users = createUsers(null);
    await expect(users.findById("1")).rejects.toThrow("set DATABASE_URL");
    await expect(
      users.upsertFromGitHub({ githubUserId: 1, login: "a", name: null, avatarUrl: null }),
    ).rejects.toThrow("set DATABASE_URL");
  });

  it("upserts by github_user_id and maps the row", async () => {
    const queries = [];
    const pool = {
      async query(sql, params) {
        queries.push({ sql, params });
        return {
          rows: [
            {
              id: "5",
              github_user_id: "42",
              github_login: "octocat",
              name: "Mona",
              avatar_url: null,
            },
          ],
        };
      },
    };
    const user = await createUsers(pool).upsertFromGitHub({
      githubUserId: 42,
      login: "octocat",
      name: "Mona",
      avatarUrl: null,
    });
    expect(user).toEqual({
      id: "5",
      githubUserId: "42",
      login: "octocat",
      name: "Mona",
      avatarUrl: null,
    });
    expect(queries[0].sql).toMatch(/ON CONFLICT \(github_user_id\) DO UPDATE/);
    expect(queries[0].params).toEqual([42, "octocat", "Mona", null]);
  });
});

// Runs against a real Postgres when TEST_DATABASE_URL is set, in a throwaway schema
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("createUsers (against Postgres)", () => {
  const schema = `test_users_${process.pid}_${Date.now()}`;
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

  it("creates a new user, then reuses them on the next sign-in", async () => {
    const users = createUsers(pool);
    const created = await users.upsertFromGitHub({
      githubUserId: 42,
      login: "old-login",
      name: null,
      avatarUrl: null,
    });
    const again = await users.upsertFromGitHub({
      githubUserId: 42,
      login: "octocat",
      name: "Mona",
      avatarUrl: "https://a/x.png",
    });

    expect(again.id).toBe(created.id);
    expect(await users.findById(created.id)).toEqual({
      id: created.id,
      githubUserId: "42",
      login: "octocat",
      name: "Mona",
      avatarUrl: "https://a/x.png",
    });
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM users");
    expect(rows[0].n).toBe(1);
    expect(await users.findById("999999")).toBeNull();
  });
});
