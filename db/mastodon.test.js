import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import pg from "pg";
import { createMastodonStore, TOKEN_FIELD } from "./mastodon.js";
import { createSecrets, pgKeyStore, LocalKeyWrapper } from "../util/secrets.js";
import { migrate } from "./migrate.js";

const masterKey = crypto.randomBytes(32).toString("base64");

function memoryKeyStore() {
  const rows = new Map();
  return {
    async currentKey(userId) {
      return rows.get(`${userId}:1`) || null;
    },
    async getKey(userId, keyVersion) {
      return rows.get(`${userId}:${keyVersion}`) || null;
    },
    async addKey(userId, keyVersion, wrappedKey) {
      const id = `${userId}:${keyVersion}`;
      if (!rows.has(id)) rows.set(id, { key_version: keyVersion, wrapped_key: wrappedKey });
      return rows.get(id);
    },
  };
}

function memorySecrets() {
  return createSecrets({ keyWrapper: new LocalKeyWrapper(masterKey), keyStore: memoryKeyStore() });
}

// Records queries; answers with whatever `answer` returns for each one
function fakePool(answer = () => []) {
  const queries = [];
  return {
    queries,
    query: async (sql, params) => (queries.push({ sql, params }), { rows: answer(sql, params) }),
  };
}

describe("createMastodonStore", () => {
  it("says Mastodon needs DATABASE_URL", async () => {
    await expect(createMastodonStore(null, memorySecrets()).getConnection("1")).rejects.toThrow(
      "set DATABASE_URL",
    );
  });

  it("stores the token encrypted with the connection, and round-trips it", async () => {
    const secrets = memorySecrets();
    const writer = fakePool();
    await createMastodonStore(writer, secrets).saveConnection("7", {
      instance: "https://m.example",
      handle: "@me@m.example",
      token: "user-token",
    });

    const [{ sql, params }] = writer.queries;
    expect(sql).toMatch(/INSERT INTO secrets[\s\S]*INSERT INTO mastodon_connections/);
    const [userId, field, iv, ciphertext, tag, key_version, instance, handle] = params;
    expect([userId, field, key_version, instance, handle]).toEqual([
      "7",
      TOKEN_FIELD,
      1,
      "https://m.example",
      "@me@m.example",
    ]);
    expect(JSON.stringify(params)).not.toContain("user-token");

    const stored = { iv, ciphertext, tag, key_version };
    const reader = createMastodonStore(
      fakePool(() => [stored]),
      secrets,
    );
    expect(await reader.getToken("7")).toBe("user-token");
    // Another user's row can't be opened with this one's keys
    await expect(reader.getToken("8")).rejects.toThrow("Could not decrypt secret");
    expect(await createMastodonStore(fakePool(), secrets).getToken("7")).toBeNull();
  });

  it("maps the connection without the token", async () => {
    const pool = fakePool(() => [
      { instance: "https://m.example", account_handle: "@a@m.example" },
    ]);
    const store = createMastodonStore(pool, memorySecrets());
    expect(await store.getConnection("7")).toEqual({
      instance: "https://m.example",
      handle: "@a@m.example",
    });
    expect(await createMastodonStore(fakePool(), memorySecrets()).getConnection("7")).toBeNull();
  });

  it("records and reads when the connection was last used", async () => {
    const at = new Date("2026-12-20T09:15:00Z");
    const pool = fakePool(() => [
      { instance: "https://m.example", account_handle: "@a", last_used_at: at },
    ]);
    const store = createMastodonStore(pool, memorySecrets());
    expect((await store.getConnection("7")).lastUsedAt).toBe(at);
    await store.markUsed("7");
    expect(pool.queries[1].sql).toBe(
      "UPDATE mastodon_connections SET last_used_at = now() WHERE user_id = $1",
    );
    expect(pool.queries[1].params).toEqual(["7"]);
  });

  it("deletes the connection and the token together", async () => {
    const pool = fakePool();
    await createMastodonStore(pool, memorySecrets()).deleteConnection("7");
    expect(pool.queries).toHaveLength(1);
    expect(pool.queries[0].sql).toMatch(/DELETE FROM secrets WHERE user_id = \$1 AND field = \$2/);
    expect(pool.queries[0].sql).toMatch(/DELETE FROM mastodon_connections WHERE user_id = \$1/);
    expect(pool.queries[0].params).toEqual(["7", TOKEN_FIELD]);
  });

  it("returns the app saved first when two registrations race", async () => {
    const pool = fakePool((sql) =>
      sql.startsWith("INSERT") ? [] : [{ client_id: "first", client_secret: "s1" }],
    );
    const store = createMastodonStore(pool, memorySecrets());
    expect(
      await store.saveApp({
        instance: "https://m.example",
        redirectUri: "https://cb",
        clientId: "second",
        clientSecret: "s2",
      }),
    ).toEqual({ clientId: "first", clientSecret: "s1" });
    expect(pool.queries[0].sql).toMatch(
      /ON CONFLICT \(instance, redirect_uri, scopes\) DO NOTHING/,
    );
    expect(pool.queries[1].params).toEqual(["https://m.example", "https://cb", "write:statuses"]);
  });
});

// Runs against a real Postgres when TEST_DATABASE_URL is set, in a throwaway schema
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("createMastodonStore (against Postgres)", () => {
  const schema = `test_mastodon_${process.pid}_${Date.now()}`;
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

  it("saves, reads, replaces and deletes a connection and its encrypted token", async () => {
    const {
      rows: [user],
    } = await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES (1, 'octocat') RETURNING id",
    );
    const secrets = createSecrets({
      keyWrapper: new LocalKeyWrapper(masterKey),
      keyStore: pgKeyStore(pool),
    });
    const store = createMastodonStore(pool, secrets);

    await store.saveConnection(user.id, {
      instance: "https://a.example",
      handle: "@me@a.example",
      token: "one",
    });
    // The first connection got the default scopes; the replacement has profile too
    expect((await store.getConnection(user.id)).scopes).toBe("write:statuses");
    await store.saveConnection(user.id, {
      instance: "https://b.example",
      handle: "@me@b.example",
      token: "two",
      scopes: "write:statuses profile",
    });
    // Replacing the connection starts it afresh: not used yet
    expect(await store.getConnection(user.id)).toEqual({
      instance: "https://b.example",
      handle: "@me@b.example",
      scopes: "write:statuses profile",
      lastUsedAt: null,
    });
    expect(await store.getToken(user.id)).toBe("two");
    await store.markUsed(user.id);
    expect((await store.getConnection(user.id)).lastUsedAt).toBeInstanceOf(Date);
    const { rows } = await pool.query("SELECT ciphertext FROM secrets WHERE user_id = $1", [
      user.id,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].ciphertext.toString("utf8")).not.toContain("two");

    await store.deleteConnection(user.id);
    expect(await store.getConnection(user.id)).toBeNull();
    expect(await store.getToken(user.id)).toBeNull();
  });

  it("keeps one app per instance and redirect URI", async () => {
    const store = createMastodonStore(pool, null);
    const app = { instance: "https://a.example", redirectUri: "https://cb" };
    await store.saveApp({ ...app, clientId: "first", clientSecret: "s1" });
    expect(await store.saveApp({ ...app, clientId: "second", clientSecret: "s2" })).toEqual({
      clientId: "first",
      clientSecret: "s1",
    });
    expect(await store.findApp(app.instance, app.redirectUri)).toEqual({
      clientId: "first",
      clientSecret: "s1",
    });
    expect(await store.findApp(app.instance, "https://other")).toBeNull();
  });

  it("keeps a separate app per set of scopes on the same instance and redirect URI", async () => {
    const store = createMastodonStore(pool, null);
    const app = { instance: "https://s.example", redirectUri: "https://cb" };
    await store.saveApp({ ...app, clientId: "old", clientSecret: "s1" }); //write:statuses only
    await store.saveApp({
      ...app,
      scopes: "write:statuses profile",
      clientId: "new",
      clientSecret: "s2",
    });
    expect((await store.findApp(app.instance, app.redirectUri)).clientId).toBe("old");
    expect(
      (await store.findApp(app.instance, app.redirectUri, "write:statuses profile")).clientId,
    ).toBe("new");
  });
});
