// Each user's publishing settings: the App installation, the one repo notes go to, and how
// notes are written there (util/publishing.js fills in defaults for empty values), their AI
// provider, and their encrypted secrets.
// `secrets` is util/secrets.js (encryptSecret/decryptSecret); tests pass their own.
function createSettings(pool, secrets = require("../util/secrets")) {
  function db() {
    if (!pool) throw new Error("Settings need a database: set DATABASE_URL");
    return pool;
  }

  return {
    async get(userId) {
      const { rows } = await db().query(
        `SELECT installation_id, repo_id, repo_full_name, content_dir, front_matter, url_template,
           branch, draft, ai_base_url, ai_model, blog_description FROM settings WHERE user_id = $1`,
        [userId],
      );
      if (!rows[0]) return null;
      const row = rows[0];
      return {
        installationId: row.installation_id && String(row.installation_id),
        repoId: row.repo_id && String(row.repo_id),
        repoFullName: row.repo_full_name,
        contentDir: row.content_dir,
        frontMatter: row.front_matter,
        urlTemplate: row.url_template,
        branch: row.branch,
        draft: row.draft,
        aiBaseUrl: row.ai_base_url,
        aiModel: row.ai_model,
        blogDescription: row.blog_description,
      };
    },

    // The user's AI provider; empty values are stored as NULL (no provider of their own)
    async saveAi(userId, { aiBaseUrl, aiModel, blogDescription }) {
      await db().query(
        "UPDATE settings SET ai_base_url = $2, ai_model = $3, blog_description = $4 WHERE user_id = $1",
        [userId, aiBaseUrl || null, aiModel || null, blogDescription || null],
      );
    },

    // Secrets (such as the AI key, field "ai_key") are encrypted before they reach the database
    // and decrypted after; the table only holds util/secrets.js records. Null when none is saved.
    async getSecret(userId, field) {
      const { rows } = await db().query(
        "SELECT iv, ciphertext, tag, key_version FROM secrets WHERE user_id = $1 AND field = $2",
        [userId, field],
      );
      return rows[0] ? secrets.decryptSecret(userId, field, rows[0]) : null;
    },

    async saveSecret(userId, field, plaintext) {
      const { iv, ciphertext, tag, key_version } = await secrets.encryptSecret(
        userId,
        field,
        plaintext,
      );
      await db().query(
        `INSERT INTO secrets (user_id, field, iv, ciphertext, tag, key_version)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id, field) DO UPDATE SET iv = EXCLUDED.iv,
           ciphertext = EXCLUDED.ciphertext, tag = EXCLUDED.tag,
           key_version = EXCLUDED.key_version, updated_at = now()`,
        [userId, field, iv, ciphertext, tag, key_version],
      );
    },

    async deleteSecret(userId, field) {
      await db().query("DELETE FROM secrets WHERE user_id = $1 AND field = $2", [userId, field]);
    },

    // Values from util/publishing.js parseSettingsForm; an empty branch means the default branch
    async savePublishing(userId, { contentDir, frontMatter, urlTemplate, branch, draft }) {
      await db().query(
        `UPDATE settings SET content_dir = $2, front_matter = $3, url_template = $4, branch = $5,
           draft = $6 WHERE user_id = $1`,
        [userId, contentDir, frontMatter, urlTemplate, branch || null, draft],
      );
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
