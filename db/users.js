// Users who signed in with GitHub, keyed by their GitHub user id
const COLUMNS = "id, github_user_id, github_login, name, avatar_url";

function toUser(row) {
  if (!row) return null;
  return {
    id: String(row.id), //bigint comes back as a string from pg
    githubUserId: String(row.github_user_id),
    login: row.github_login,
    name: row.name,
    avatarUrl: row.avatar_url,
  };
}

function createUsers(pool) {
  function db() {
    if (!pool) throw new Error("Sign-in needs a database: set DATABASE_URL");
    return pool;
  }

  return {
    // Creates the user on first sign-in, refreshes their profile on later ones
    async upsertFromGitHub({ githubUserId, login, name, avatarUrl }) {
      const { rows } = await db().query(
        `INSERT INTO users (github_user_id, github_login, name, avatar_url)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (github_user_id) DO UPDATE
           SET github_login = EXCLUDED.github_login,
               name = EXCLUDED.name,
               avatar_url = EXCLUDED.avatar_url
         RETURNING ${COLUMNS}`,
        [githubUserId, login, name, avatarUrl],
      );
      return toUser(rows[0]);
    },

    // A suspended user is not found, so their session signs out on its next request
    async findById(id) {
      const { rows } = await db().query(
        `SELECT ${COLUMNS} FROM users
         WHERE id = $1
           AND NOT EXISTS (
             SELECT 1 FROM suspended_github_users s WHERE s.github_user_id = users.github_user_id
           )`,
        [id],
      );
      return toUser(rows[0]);
    },

    // Checked at sign-in, before the users row is created or refreshed
    async isSuspended(githubUserId) {
      const { rows } = await db().query(
        "SELECT 1 FROM suspended_github_users WHERE github_user_id = $1",
        [githubUserId],
      );
      return rows.length > 0;
    },
  };
}

module.exports = { createUsers };
