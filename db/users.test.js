import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "./users.js";
import { openTestDatabase } from "./testDatabase.js";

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

// Against TEST_DATABASE_URL's Postgres in a throwaway schema, or an in-memory PGlite without it
describe("createUsers (against a database)", () => {
  let db;
  let pool;

  beforeAll(async () => {
    db = await openTestDatabase("users");
    pool = db.pool;
  });

  afterAll(async () => {
    await db?.close();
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
