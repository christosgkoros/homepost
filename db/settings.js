// Each user's publishing settings: the App installation and the one repo notes go to
function createSettings(pool) {
  function db() {
    if (!pool) throw new Error("Settings need a database: set DATABASE_URL");
    return pool;
  }

  return {
    async get(userId) {
      const { rows } = await db().query(
        "SELECT installation_id, repo_id, repo_full_name FROM settings WHERE user_id = $1",
        [userId],
      );
      if (!rows[0]) return null;
      const { installation_id, repo_id, repo_full_name } = rows[0];
      return {
        installationId: installation_id && String(installation_id),
        repoId: repo_id && String(repo_id),
        repoFullName: repo_full_name,
      };
    },

    // A new installation forgets the repo picked from the old one
    async saveInstallation(userId, installationId) {
      await db().query(
        `INSERT INTO settings (user_id, installation_id) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE
           SET installation_id = EXCLUDED.installation_id, repo_id = NULL, repo_full_name = NULL`,
        [userId, installationId],
      );
    },

    async saveRepo(userId, { id, fullName }) {
      await db().query("UPDATE settings SET repo_id = $2, repo_full_name = $3 WHERE user_id = $1", [
        userId,
        id,
        fullName,
      ]);
    },

    // The App was uninstalled or suspended: whoever used it has no installation or repo now
    async clearInstallation(installationId) {
      await db().query(
        `UPDATE settings SET installation_id = NULL, repo_id = NULL, repo_full_name = NULL
         WHERE installation_id = $1`,
        [installationId],
      );
    },

    // Repos were taken out of the installation: forget the selected one if it was among them
    async removeRepos(installationId, repoIds) {
      if (!repoIds.length) return;
      await db().query(
        `UPDATE settings SET repo_id = NULL, repo_full_name = NULL
         WHERE installation_id = $1 AND repo_id = ANY($2::bigint[])`,
        [installationId, repoIds.map(String)],
      );
    },
  };
}

module.exports = { createSettings };
