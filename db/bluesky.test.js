import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { createBlueskyStore, LOCK_NAMESPACE } from "./bluesky.js";
import { createSecrets, pgKeyStore, LocalKeyWrapper } from "../util/secrets.js";
import { openTestDatabase } from "./testDatabase.js";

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

// Records queries; answers with whatever `answer` returns for each one. connect() hands out a
// client that records into the same list and notes how it was released.
function fakePool(answer = () => []) {
  const queries = [];
  const query = async (sql, params) => {
    queries.push({ sql, params });
    return { rows: answer(sql, params) };
  };
  const pool = {
    queries,
    released: [],
    query,
    async connect() {
      return { query, release: (err) => pool.released.push(err) };
    },
  };
  return pool;
}

const state = {
  iss: "https://bsky.social",
  dpopJwk: { kty: "EC", crv: "P-256", d: "private-dpop-key", x: "x", y: "y" },
  verifier: "pkce-verifier",
  appState: "next=/settings",
};

const session = {
  dpopJwk: { kty: "EC", crv: "P-256", d: "session-dpop-key", x: "x", y: "y" },
  authMethod: { method: "private_key_jwt", kid: "k1" },
  tokenSet: {
    iss: "https://bsky.social",
    sub: "did:plc:abcdefghijklmnopqrstuvwx",
    aud: "https://pds.example",
    scope: "atproto",
    access_token: "access-secret",
    refresh_token: "refresh-secret",
    token_type: "DPoP",
  },
};
const did = session.tokenSet.sub;

// The sealed record from a recorded INSERT, in the column order the store uses
const sealedFrom = (params, from) => ({
  iv: params[from],
  ciphertext: params[from + 1],
  tag: params[from + 2],
  key_version: params[from + 3],
});

describe("createBlueskyStore", () => {
  it("says Bluesky needs DATABASE_URL", async () => {
    await expect(createBlueskyStore(null, memorySecrets()).getConnection("1")).rejects.toThrow(
      "set DATABASE_URL",
    );
  });

  describe("stateStore", () => {
    it("stores state encrypted, cleans up expired rows first, and round-trips it", async () => {
      const secrets = memorySecrets();
      const writer = fakePool();
      await createBlueskyStore(writer, secrets).stateStore("7").set("st-1", state);

      expect(writer.queries).toHaveLength(2);
      expect(writer.queries[0].sql).toMatch(
        /DELETE FROM bluesky_oauth_states WHERE expires_at <= now\(\)/,
      );
      const { sql, params } = writer.queries[1];
      expect(sql).toMatch(/INSERT INTO bluesky_oauth_states/);
      expect(params.slice(0, 2)).toEqual(["st-1", "7"]);
      expect(JSON.stringify(params)).not.toMatch(/private-dpop-key|pkce-verifier/);

      const stored = sealedFrom(params, 2);
      const reader = createBlueskyStore(
        fakePool(() => [stored]),
        secrets,
      );
      expect(await reader.stateStore("7").get("st-1")).toEqual(state);
      // The AAD binds the value to its user and its key
      await expect(reader.stateStore("8").get("st-1")).rejects.toThrow("Could not decrypt");
      await expect(reader.stateStore("7").get("st-2")).rejects.toThrow("Could not decrypt");
    });

    it("only reads unexpired state belonging to the user", async () => {
      const pool = fakePool();
      expect(await createBlueskyStore(pool, memorySecrets()).stateStore("7").get("st-1")).toBe(
        undefined,
      );
      expect(pool.queries[0].sql).toMatch(/key = \$1 AND user_id = \$2 AND expires_at > now\(\)/);
      expect(pool.queries[0].params).toEqual(["st-1", "7"]);
    });

    it("deletes only the user's state", async () => {
      const pool = fakePool();
      await createBlueskyStore(pool, memorySecrets()).stateStore("7").del("st-1");
      expect(pool.queries[0].sql).toMatch(
        /DELETE FROM bluesky_oauth_states WHERE key = \$1 AND user_id = \$2/,
      );
      expect(pool.queries[0].params).toEqual(["st-1", "7"]);
    });
  });

  describe("sessionStore", () => {
    it("stores the session encrypted with its DID, PDS and issuer, and round-trips it", async () => {
      const secrets = memorySecrets();
      const writer = fakePool();
      await createBlueskyStore(writer, secrets).sessionStore("7").set(did, session);

      const [{ sql, params }] = writer.queries;
      expect(sql).toMatch(/INSERT INTO bluesky_connections[\s\S]*ON CONFLICT \(user_id\)/);
      expect(params.slice(0, 4)).toEqual(["7", did, "https://pds.example", "https://bsky.social"]);
      expect(JSON.stringify(params)).not.toMatch(/access-secret|refresh-secret|session-dpop-key/);

      const stored = sealedFrom(params, 4);
      const reader = createBlueskyStore(
        fakePool(() => [stored]),
        secrets,
      );
      expect(await reader.sessionStore("7").get(did)).toEqual(session);
      await expect(reader.sessionStore("8").get(did)).rejects.toThrow("Could not decrypt");
      await expect(
        reader.sessionStore("7").get("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz"),
      ).rejects.toThrow("Could not decrypt");
    });

    it("returns undefined when there is no session, and deletes only the user's", async () => {
      const pool = fakePool();
      const store = createBlueskyStore(pool, memorySecrets()).sessionStore("7");
      expect(await store.get(did)).toBe(undefined);
      expect(pool.queries[0].params).toEqual(["7", did]);

      await store.del(did);
      expect(pool.queries[1].sql).toMatch(
        /DELETE FROM bluesky_connections WHERE user_id = \$1 AND did = \$2/,
      );
      expect(pool.queries[1].params).toEqual(["7", did]);
    });
  });

  describe("requestLock", () => {
    it("runs fn inside a transaction holding the advisory lock for the name", async () => {
      const pool = fakePool();
      const result = await createBlueskyStore(pool, memorySecrets()).requestLock("refresh", () => {
        pool.queries.push({ sql: "fn" });
        return 42;
      });

      expect(result).toBe(42);
      expect(pool.queries.map((q) => q.sql)).toEqual([
        "BEGIN",
        "SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))",
        "fn",
        "COMMIT",
      ]);
      expect(pool.queries[1].params).toEqual([LOCK_NAMESPACE, "refresh"]);
      expect(pool.released).toEqual([undefined]);
    });

    it("rolls back, releases the connection and rethrows when fn fails", async () => {
      const pool = fakePool();
      await expect(
        createBlueskyStore(pool, memorySecrets()).requestLock("refresh", async () => {
          throw new Error("refresh failed");
        }),
      ).rejects.toThrow("refresh failed");
      expect(pool.queries.at(-1).sql).toBe("ROLLBACK");
      expect(pool.queries.map((q) => q.sql)).not.toContain("COMMIT");
      expect(pool.released).toEqual([undefined]);
    });

    it("locks in memory on a one-connection pool, serialising one name only", async () => {
      const pool = Object.assign(fakePool(), { options: { max: 1 } });
      const store = createBlueskyStore(pool, memorySecrets());
      const events = [];
      let releaseFirst;
      const first = store.requestLock("same", async () => {
        events.push("first start");
        await new Promise((done) => (releaseFirst = done));
        events.push("first end");
      });
      const second = store.requestLock("same", async () => events.push("second"));
      expect(await store.requestLock("other", async () => "other")).toBe("other");
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(events).toEqual(["first start"]);
      releaseFirst();
      await Promise.all([first, second]);
      expect(events).toEqual(["first start", "first end", "second"]);

      await expect(
        store.requestLock("same", async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(await store.requestLock("same", async () => "again")).toBe("again");
      // No connection taken, no advisory lock
      expect(pool.queries).toEqual([]);
      expect(pool.released).toEqual([]);
    });
  });

  it("maps the connection without the session", async () => {
    const pool = fakePool(() => [
      { did, handle: "me.example", pds_url: "https://pds.example", issuer: "https://bsky.social" },
    ]);
    expect(await createBlueskyStore(pool, memorySecrets()).getConnection("7")).toEqual({
      did,
      handle: "me.example",
      pdsUrl: "https://pds.example",
      issuer: "https://bsky.social",
    });
    expect(await createBlueskyStore(fakePool(), memorySecrets()).getConnection("7")).toBeNull();
  });

  it("deletes only this user's connection and pending state", async () => {
    const pool = fakePool();
    await createBlueskyStore(pool, memorySecrets()).deleteConnection(7);
    expect(pool.queries).toEqual([
      { sql: "DELETE FROM bluesky_connections WHERE user_id = $1", params: ["7"] },
      { sql: "DELETE FROM bluesky_oauth_states WHERE user_id = $1", params: ["7"] },
    ]);
  });
});

// Against TEST_DATABASE_URL's Postgres in a throwaway schema, or an in-memory PGlite without it
describe("createBlueskyStore (against a database)", () => {
  let db;
  let pool;
  let store;
  let userId;

  beforeAll(async () => {
    db = await openTestDatabase("bluesky");
    pool = db.pool;
    const {
      rows: [user],
    } = await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES (1, 'octocat') RETURNING id",
    );
    userId = user.id;
    const secrets = createSecrets({
      keyWrapper: new LocalKeyWrapper(masterKey),
      keyStore: pgKeyStore(pool),
    });
    store = createBlueskyStore(pool, secrets);
  });

  afterAll(async () => {
    await db?.close();
  });

  it("round-trips state encrypted, hides expired state and cleans it up", async () => {
    const states = store.stateStore(userId);
    await states.set("fresh", state);
    expect(await states.get("fresh")).toEqual(state);
    const { rows } = await pool.query(
      `SELECT ciphertext, extract(epoch FROM expires_at - now())::int AS ttl
       FROM bluesky_oauth_states WHERE key = 'fresh'`,
    );
    expect(rows[0].ciphertext.toString("utf8")).not.toContain("private-dpop-key");
    expect(rows[0].ttl).toBeGreaterThan(590);
    expect(rows[0].ttl).toBeLessThanOrEqual(600);

    await states.set("old", state);
    await pool.query(
      "UPDATE bluesky_oauth_states SET expires_at = now() - interval '1 second' WHERE key = 'old'",
    );
    expect(await states.get("old")).toBe(undefined);
    await states.set("newer", state);
    const { rows: keys } = await pool.query("SELECT key FROM bluesky_oauth_states ORDER BY key");
    expect(keys.map((row) => row.key)).toEqual(["fresh", "newer"]);

    expect(await store.stateStore("999").get("fresh")).toBe(undefined);
    await states.del("fresh");
    expect(await states.get("fresh")).toBe(undefined);
  });

  it("saves, replaces and deletes the session and connection", async () => {
    const sessions = store.sessionStore(userId);
    await sessions.set(did, session);
    await store.saveHandle(userId, did, "me.example");
    expect(await sessions.get(did)).toEqual(session);

    // A refresh for the same DID keeps the handle
    const refreshed = { ...session, tokenSet: { ...session.tokenSet, access_token: "next" } };
    await sessions.set(did, refreshed);
    expect(await sessions.get(did)).toEqual(refreshed);
    expect(await store.getConnection(userId)).toEqual({
      did,
      handle: "me.example",
      pdsUrl: "https://pds.example",
      issuer: "https://bsky.social",
    });
    const { rows } = await pool.query("SELECT session_ciphertext FROM bluesky_connections");
    expect(rows).toHaveLength(1);
    expect(rows[0].session_ciphertext.toString("utf8")).not.toContain("refresh-secret");

    await sessions.del(did);
    expect(await sessions.get(did)).toBe(undefined);
    expect(await store.getConnection(userId)).toBeNull();
  });

  it("deleteConnection removes the session and pending state", async () => {
    await store.sessionStore(userId).set(did, session);
    await store.stateStore(userId).set("pending", state);
    await store.deleteConnection(userId);
    expect(await store.getConnection(userId)).toBeNull();
    expect(await store.stateStore(userId).get("pending")).toBe(undefined);
  });

  it("drops the connection and pending state when the user is deleted", async () => {
    const {
      rows: [other],
    } = await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES (2, 'other') RETURNING id",
    );
    await store.stateStore(other.id).set("theirs", state);
    await store.sessionStore(other.id).set(did, session);
    await pool.query("DELETE FROM users WHERE id = $1", [other.id]);
    const { rowCount: states } = await pool.query(
      "SELECT 1 FROM bluesky_oauth_states WHERE user_id = $1",
      [other.id],
    );
    const { rowCount: connections } = await pool.query(
      "SELECT 1 FROM bluesky_connections WHERE user_id = $1",
      [other.id],
    );
    expect([states, connections]).toEqual([0, 0]);
  });

  it("serialises two callers of the same lock name", async () => {
    const events = [];
    let releaseFirst;
    let first;
    await new Promise((resolve) => {
      first = store.requestLock("did:plc:same", async () => {
        events.push("first start");
        resolve();
        await new Promise((done) => (releaseFirst = done));
        events.push("first end");
      });
    });

    const second = store.requestLock("did:plc:same", async () => events.push("second start"));
    // Another name is not blocked
    await store.requestLock("did:plc:other", async () => events.push("other"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events).toEqual(["first start", "other"]);

    releaseFirst();
    await Promise.all([first, second]);
    expect(events).toEqual(["first start", "other", "first end", "second start"]);
  });

  // The library refreshes the session inside the lock, through the pool: on PGlite's single
  // connection that must not wait for the connection the lock holds
  it("lets the locked function use the store", async () => {
    await store.sessionStore(userId).set(did, session);
    const got = await store.requestLock(did, () => store.sessionStore(userId).get(did));
    expect(got).toEqual(session);
  });

  it("releases the lock when the locked function throws", async () => {
    await expect(
      store.requestLock("did:plc:fails", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await store.requestLock("did:plc:fails", async () => "again")).toBe("again");
  });
});
