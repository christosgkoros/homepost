// Mastodon storage: the service's app on each instance (mastodon_apps) and each user's
// connection (mastodon_connections). The user's access token is envelope-encrypted through
// util/secrets.js and stored in secrets under the field mastodon_token, so the user id and field
// name are its additional authenticated data. App client secrets are plaintext by decision: they
// belong to the service and grant no account access by themselves.
const TOKEN_FIELD = "mastodon_token";

/**
 * @param {import("pg").Pool|null} pool
 * @param {{ encryptSecret: Function, decryptSecret: Function }} [secrets] defaults to util/secrets
 */
function createMastodonStore(pool, secrets = require("../util/secrets")) {
  function db() {
    if (!pool) throw new Error("Mastodon needs a database: set DATABASE_URL");
    return pool;
  }

  const toApp = (row) => row && { clientId: row.client_id, clientSecret: row.client_secret };

  return {
    async findApp(instance, redirectUri) {
      const { rows } = await db().query(
        "SELECT client_id, client_secret FROM mastodon_apps WHERE instance = $1 AND redirect_uri = $2",
        [instance, redirectUri],
      );
      return toApp(rows[0]) || null;
    },

    // Returns the stored app; if another request saved one for this instance first, that one wins
    async saveApp({ instance, redirectUri, clientId, clientSecret }) {
      const { rows } = await db().query(
        `INSERT INTO mastodon_apps (instance, redirect_uri, client_id, client_secret)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (instance, redirect_uri) DO NOTHING
         RETURNING client_id, client_secret`,
        [instance, redirectUri, clientId, clientSecret],
      );
      return toApp(rows[0]) || this.findApp(instance, redirectUri);
    },

    // Saves the instance, handle and encrypted token together, replacing any earlier connection
    async saveConnection(userId, { instance, handle, token }) {
      const sealed = await secrets.encryptSecret(userId, TOKEN_FIELD, token);
      await db().query(
        `WITH secret AS (
           INSERT INTO secrets (user_id, field, iv, ciphertext, tag, key_version)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id, field) DO UPDATE
             SET iv = EXCLUDED.iv, ciphertext = EXCLUDED.ciphertext, tag = EXCLUDED.tag,
                 key_version = EXCLUDED.key_version, updated_at = now()
         )
         INSERT INTO mastodon_connections (user_id, instance, account_handle)
         VALUES ($1, $7, $8)
         ON CONFLICT (user_id) DO UPDATE
           SET instance = EXCLUDED.instance, account_handle = EXCLUDED.account_handle,
               connected_at = now(), last_used_at = NULL`,
        [
          String(userId),
          TOKEN_FIELD,
          sealed.iv,
          sealed.ciphertext,
          sealed.tag,
          sealed.key_version,
          instance,
          handle,
        ],
      );
    },

    // { instance, handle, lastUsedAt } without the token, or null when the user has not connected
    async getConnection(userId) {
      const { rows } = await db().query(
        "SELECT instance, account_handle, last_used_at FROM mastodon_connections WHERE user_id = $1",
        [String(userId)],
      );
      const row = rows[0];
      return row
        ? { instance: row.instance, handle: row.account_handle, lastUsedAt: row.last_used_at }
        : null;
    },

    // After a note was posted with the connection
    async markUsed(userId) {
      await db().query("UPDATE mastodon_connections SET last_used_at = now() WHERE user_id = $1", [
        String(userId),
      ]);
    },

    // The decrypted access token, or null when none is stored
    async getToken(userId) {
      const { rows } = await db().query(
        "SELECT iv, ciphertext, tag, key_version FROM secrets WHERE user_id = $1 AND field = $2",
        [String(userId), TOKEN_FIELD],
      );
      return rows[0] ? secrets.decryptSecret(userId, TOKEN_FIELD, rows[0]) : null;
    },

    // Forgets the connection and the token together
    async deleteConnection(userId) {
      await db().query(
        `WITH secret AS (DELETE FROM secrets WHERE user_id = $1 AND field = $2)
         DELETE FROM mastodon_connections WHERE user_id = $1`,
        [String(userId), TOKEN_FIELD],
      );
    },
  };
}

module.exports = { createMastodonStore, TOKEN_FIELD };
