// Bluesky storage for @atproto/oauth-client-node: pending authorizations (bluesky_oauth_states),
// each user's connection and OAuth session (bluesky_connections), and the requestLock the library
// uses so two instances never refresh the same session at once.
//
// Stored values hold DPoP private keys, PKCE verifiers and tokens, so they are sealed through
// util/secrets.js. The AAD is the user id plus a field name that includes the row's key (the
// state key or the DID), so a value copied to another user, row or table fails to decrypt.
//
// The stores are bound to one signed-in user: build the OAuth client per request with
// stateStore(userId) and sessionStore(userId). That way a user can only ever read, restore or
// delete their own sessions, and the session row knows whose it is when the callback saves it.
const STATE_FIELD = "bluesky_state";
const SESSION_FIELD = "bluesky_session";

// Advisory locks taken here use the two-int key space: this namespace plus hashtext(name).
// The migration lock (db/migrate.js) uses the one-bigint key space, so the two never collide.
const LOCK_NAMESPACE = 7_351_207;

const stateField = (key) => `${STATE_FIELD}:${key}`;
const sessionField = (did) => `${SESSION_FIELD}:${did}`;

/**
 * @param {import("pg").Pool|null} pool
 * @param {{ encryptSecret: Function, decryptSecret: Function }} [secrets] defaults to util/secrets
 */
function createBlueskyStore(pool, secrets = require("../util/secrets")) {
  function db() {
    if (!pool) throw new Error("Bluesky needs a database: set DATABASE_URL");
    return pool;
  }

  async function seal(userId, field, value) {
    return secrets.encryptSecret(userId, field, JSON.stringify(value));
  }

  async function unseal(userId, field, record) {
    return JSON.parse(await secrets.decryptSecret(userId, field, record));
  }

  async function deleteExpiredStates() {
    await db().query("DELETE FROM bluesky_oauth_states WHERE expires_at <= now()");
  }

  // The library's StateStore for one user: get/set/del by state key. Entries expire after 10
  // minutes (the column default); expired ones are never returned and are removed on each set.
  function stateStore(userId) {
    const user = String(userId);
    return {
      async set(key, state) {
        const sealed = await seal(user, stateField(key), state);
        await deleteExpiredStates();
        await db().query(
          `INSERT INTO bluesky_oauth_states (key, user_id, iv, ciphertext, tag, key_version)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (key) DO UPDATE
             SET user_id = EXCLUDED.user_id, iv = EXCLUDED.iv, ciphertext = EXCLUDED.ciphertext,
                 tag = EXCLUDED.tag, key_version = EXCLUDED.key_version,
                 expires_at = now() + interval '10 minutes'`,
          [key, user, sealed.iv, sealed.ciphertext, sealed.tag, sealed.key_version],
        );
      },

      async get(key) {
        const { rows } = await db().query(
          `SELECT iv, ciphertext, tag, key_version FROM bluesky_oauth_states
           WHERE key = $1 AND user_id = $2 AND expires_at > now()`,
          [key, user],
        );
        return rows[0] ? unseal(user, stateField(key), rows[0]) : undefined;
      },

      async del(key) {
        await db().query("DELETE FROM bluesky_oauth_states WHERE key = $1 AND user_id = $2", [
          key,
          user,
        ]);
      },
    };
  }

  // The library's SessionStore for one user: get/set/del by DID. One connection per user; saving
  // a session for a different DID replaces the old connection and forgets its handle.
  function sessionStore(userId) {
    const user = String(userId);
    return {
      async set(did, session) {
        const sealed = await seal(user, sessionField(did), session);
        const { iss, aud } = session.tokenSet || {};
        await db().query(
          `INSERT INTO bluesky_connections (user_id, did, pds_url, issuer,
             session_iv, session_ciphertext, session_tag, session_key_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (user_id) DO UPDATE
             SET handle = CASE WHEN bluesky_connections.did = EXCLUDED.did
                               THEN bluesky_connections.handle END,
                 connected_at = CASE WHEN bluesky_connections.did = EXCLUDED.did
                                     THEN bluesky_connections.connected_at ELSE now() END,
                 did = EXCLUDED.did, pds_url = EXCLUDED.pds_url, issuer = EXCLUDED.issuer,
                 session_iv = EXCLUDED.session_iv,
                 session_ciphertext = EXCLUDED.session_ciphertext,
                 session_tag = EXCLUDED.session_tag,
                 session_key_version = EXCLUDED.session_key_version,
                 updated_at = now()`,
          [user, did, aud, iss, sealed.iv, sealed.ciphertext, sealed.tag, sealed.key_version],
        );
      },

      async get(did) {
        const { rows } = await db().query(
          `SELECT session_iv AS iv, session_ciphertext AS ciphertext, session_tag AS tag,
                  session_key_version AS key_version
           FROM bluesky_connections WHERE user_id = $1 AND did = $2`,
          [user, did],
        );
        return rows[0] ? unseal(user, sessionField(did), rows[0]) : undefined;
      },

      async del(did) {
        await db().query("DELETE FROM bluesky_connections WHERE user_id = $1 AND did = $2", [
          user,
          did,
        ]);
      },
    };
  }

  // A pool of one connection (the embedded PGlite, db/pglite.js) serves one process only, and fn
  // queries through the pool, so holding its only connection would deadlock: lock in memory there.
  const localLocks = new Map();
  async function requestLocalLock(name, fn) {
    const key = String(name);
    const previous = localLocks.get(key) ?? Promise.resolve();
    /** @type {(value?: unknown) => void} */
    let release = () => {};
    const done = new Promise((resolve) => (release = resolve));
    const tail = previous.then(() => done);
    localLocks.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (localLocks.get(key) === tail) localLocks.delete(key);
    }
  }

  // The library's RuntimeLock: runs fn while holding a transaction-scoped advisory lock on name,
  // so Postgres releases it when the transaction ends, or when the connection drops.
  async function requestLock(name, fn) {
    if (db().options?.max === 1) return requestLocalLock(name, fn);
    const client = await db().connect();
    let broken;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
        LOCK_NAMESPACE,
        String(name),
      ]);
      const result = await fn();
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch((rollbackErr) => (broken = rollbackErr));
      throw err;
    } finally {
      // A connection that could not roll back is discarded rather than reused
      client.release(broken);
    }
  }

  return {
    stateStore,
    sessionStore,
    requestLock,
    deleteExpiredStates,

    // { did, handle, pdsUrl, issuer } without the session, or null when the user has not connected
    async getConnection(userId) {
      const { rows } = await db().query(
        "SELECT did, handle, pds_url, issuer FROM bluesky_connections WHERE user_id = $1",
        [String(userId)],
      );
      const row = rows[0];
      return row
        ? { did: row.did, handle: row.handle, pdsUrl: row.pds_url, issuer: row.issuer }
        : null;
    },

    // Deletes the user's connection row (and the sealed session in it) and any pending
    // authorizations, so nothing of their Bluesky session is left
    async deleteConnection(userId) {
      const user = String(userId);
      await db().query("DELETE FROM bluesky_connections WHERE user_id = $1", [user]);
      await db().query("DELETE FROM bluesky_oauth_states WHERE user_id = $1", [user]);
    },

    // Records the handle once it has been resolved for the connected DID
    async saveHandle(userId, did, handle) {
      await db().query(
        "UPDATE bluesky_connections SET handle = $3 WHERE user_id = $1 AND did = $2",
        [String(userId), did, handle],
      );
    },
  };
}

module.exports = { createBlueskyStore, LOCK_NAMESPACE };
