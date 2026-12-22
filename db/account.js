// Deleting a user and everything the service holds about them. Settings, secrets, user_keys and
// mastodon_connections reference users ON DELETE CASCADE (db/account.test.js checks every foreign
// key), so deleting the users row removes them. Sessions are not linked by a key: passport keeps
// the user id in sess.passport.user (auth/passport.js), so they are matched on that.

/** @param {import("pg").Pool|null} pool */
function createAccount(pool) {
  function db() {
    if (!pool) throw new Error("Deleting an account needs a database: set DATABASE_URL");
    return pool;
  }

  return {
    // Every session of the user and the users row, in one transaction
    async deleteUser(userId) {
      const client = await db().connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM session WHERE sess->'passport'->>'user' = $1", [
          String(userId),
        ]);
        await client.query("DELETE FROM users WHERE id = $1", [String(userId)]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

module.exports = { createAccount };
