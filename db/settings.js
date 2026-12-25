// Each user's publishing settings: the App installation, the one repo notes go to, and how
// notes are written there (util/publishing.js fills in defaults for empty values), plus their
// AI model and blog description. Their OpenRouter key is envelope-encrypted through
// util/secrets.js and stored in secrets under the field openrouter_key, so the user id and field
// name are its additional authenticated data.
const OPENROUTER_KEY_FIELD = "openrouter_key";

// The saved required keys belong to one site type and content folder, so a new one clears them.
// In an UPDATE's SET, column names are the row's old values.
const keepKeysUnlessSiteChanges = (generator, contentDir) =>
  `CASE WHEN generator IS DISTINCT FROM ${generator} OR content_dir IS DISTINCT FROM ${contentDir}
     THEN NULL ELSE required_keys END`;

/**
 * @param {import("pg").Pool|null} pool
 * @param {{ encryptSecret: Function, decryptSecret: Function }} [secrets] defaults to util/secrets
 */
function createSettings(pool, secrets = require("../util/secrets")) {
  function db() {
    if (!pool) throw new Error("Settings need a database: set DATABASE_URL");
    return pool;
  }

  return {
    async get(userId) {
      const { rows } = await db().query(
        `SELECT installation_id, repo_id, repo_full_name, content_dir, path_template, front_matter,
           url_template, branch, draft, ai_model, blog_description, repo_last_used_at,
           generator, image_dir, image_url, extra_front_matter, site_skips_drafts, date_key, tags_key,
           description_key, hexo_deploys, required_keys, image_key
         FROM settings WHERE user_id = $1`,
        [userId],
      );
      if (!rows[0]) return null;
      const row = rows[0];
      return {
        installationId: row.installation_id && String(row.installation_id),
        repoId: row.repo_id && String(row.repo_id),
        repoFullName: row.repo_full_name,
        contentDir: row.content_dir,
        pathTemplate: row.path_template,
        frontMatter: row.front_matter,
        urlTemplate: row.url_template,
        branch: row.branch,
        draft: row.draft,
        aiModel: row.ai_model,
        blogDescription: row.blog_description,
        repoLastUsedAt: row.repo_last_used_at,
        generator: row.generator,
        imageDir: row.image_dir,
        imageUrl: row.image_url,
        // pg parses jsonb: an array of { key, value }, or null for none
        extraFrontMatter: row.extra_front_matter ?? null,
        // NULL means false: the site may publish draft: true pages
        siteSkipsDrafts: row.site_skips_drafts === true,
        // NULL means the generator's default (util/publishing.js publishingSettings)
        dateKey: row.date_key ?? null,
        tagsKey: row.tags_key ?? null,
        // NULL means no description line
        descriptionKey: row.description_key ?? null,
        // NULL means false: setup found no hexo deploy (git) in the site's _config.yml
        hexoDeploys: row.hexo_deploys === true,
        // NULL means none known, else { source, keys: [{ key, type? }] } (util/postCheck.js)
        requiredKeys: row.required_keys ?? null,
        // NULL means none: the content schema's image key, such as heroImage (Astro only)
        imageKey: row.image_key ?? null,
      };
    },

    // Empty values are stored as NULL: the default model, a generic prompt
    async saveAi(userId, { aiModel, blogDescription }) {
      await db().query(
        "UPDATE settings SET ai_model = $2, blog_description = $3 WHERE user_id = $1",
        [userId, aiModel || null, blogDescription || null],
      );
    },

    // On disconnect: the chosen model goes with the key, the blog description stays
    async clearAiModel(userId) {
      await db().query("UPDATE settings SET ai_model = NULL WHERE user_id = $1", [userId]);
    },

    // Whether a key is stored, without decrypting it (the composer only needs to know)
    async hasOpenRouterKey(userId) {
      const { rows } = await db().query("SELECT 1 FROM secrets WHERE user_id = $1 AND field = $2", [
        String(userId),
        OPENROUTER_KEY_FIELD,
      ]);
      return rows.length > 0;
    },

    // { lastUsedAt } when a key is stored, null otherwise, without decrypting it (for /account)
    async getOpenRouterConnection(userId) {
      const { rows } = await db().query(
        "SELECT last_used_at FROM secrets WHERE user_id = $1 AND field = $2",
        [String(userId), OPENROUTER_KEY_FIELD],
      );
      return rows[0] ? { lastUsedAt: rows[0].last_used_at } : null;
    },

    // After a suggestion made with the key
    async markOpenRouterUsed(userId) {
      await db().query(
        "UPDATE secrets SET last_used_at = now() WHERE user_id = $1 AND field = $2",
        [String(userId), OPENROUTER_KEY_FIELD],
      );
    },

    // After a note was committed to the repo
    async markRepoUsed(userId) {
      await db().query("UPDATE settings SET repo_last_used_at = now() WHERE user_id = $1", [
        userId,
      ]);
    },

    // What "Check against my posts" found (util/postCheck.js requiredKeys), or null to clear it
    async saveRequiredKeys(userId, requiredKeys) {
      await db().query("UPDATE settings SET required_keys = $2::jsonb WHERE user_id = $1", [
        userId,
        requiredKeys ? JSON.stringify(requiredKeys) : null,
      ]);
    },

    // Disconnecting the blog from /account: the App stays installed until the user uninstalls it
    async clearRepo(userId) {
      await db().query(
        `UPDATE settings SET installation_id = NULL, repo_id = NULL, repo_full_name = NULL,
           repo_last_used_at = NULL, required_keys = NULL WHERE user_id = $1`,
        [userId],
      );
    },

    // The decrypted key, or null when none is stored
    async getOpenRouterKey(userId) {
      const { rows } = await db().query(
        "SELECT iv, ciphertext, tag, key_version FROM secrets WHERE user_id = $1 AND field = $2",
        [String(userId), OPENROUTER_KEY_FIELD],
      );
      return rows[0] ? secrets.decryptSecret(userId, OPENROUTER_KEY_FIELD, rows[0]) : null;
    },

    async saveOpenRouterKey(userId, key) {
      const sealed = await secrets.encryptSecret(userId, OPENROUTER_KEY_FIELD, key);
      await db().query(
        `INSERT INTO secrets (user_id, field, iv, ciphertext, tag, key_version)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id, field) DO UPDATE
           SET iv = EXCLUDED.iv, ciphertext = EXCLUDED.ciphertext, tag = EXCLUDED.tag,
               key_version = EXCLUDED.key_version, updated_at = now(), last_used_at = NULL`,
        [
          String(userId),
          OPENROUTER_KEY_FIELD,
          sealed.iv,
          sealed.ciphertext,
          sealed.tag,
          sealed.key_version,
        ],
      );
    },

    async deleteOpenRouterKey(userId) {
      await db().query("DELETE FROM secrets WHERE user_id = $1 AND field = $2", [
        String(userId),
        OPENROUTER_KEY_FIELD,
      ]);
    },

    // Values from util/publishing.js parseSettingsForm; an empty branch means the default branch
    // and an empty path template, photo folder or photo URL prefix the default one. No extra
    // front matter keys are stored as NULL, the rest as a JSON array in their order.
    async savePublishing(
      userId,
      {
        contentDir,
        pathTemplate,
        frontMatter,
        urlTemplate,
        branch,
        draft,
        generator,
        imageDir,
        imageUrl,
        extraFrontMatter,
        siteSkipsDrafts,
        dateKey,
        tagsKey,
        descriptionKey,
      },
    ) {
      await db().query(
        `UPDATE settings SET content_dir = $2, front_matter = $3, url_template = $4, branch = $5,
           draft = $6, path_template = $7, generator = $8, image_dir = $9, image_url = $10,
           extra_front_matter = $11::jsonb, site_skips_drafts = $12, date_key = $13, tags_key = $14,
           description_key = $15, required_keys = ${keepKeysUnlessSiteChanges("$8", "$2")}
         WHERE user_id = $1`,
        [
          userId,
          contentDir,
          frontMatter,
          urlTemplate,
          branch || null,
          draft,
          pathTemplate || null,
          generator || null,
          imageDir || null,
          imageUrl || null,
          extraFrontMatter?.length ? JSON.stringify(extraFrontMatter) : null,
          Boolean(siteSkipsDrafts),
          dateKey || null,
          tagsKey || null,
          descriptionKey || null,
        ],
      );
    },

    // The /setup/content step (util/publishing.js parseSetupForm): the site type, its folder and
    // that type's defaults, whether detection found the site leaves out draft: true pages, and
    // whether it found a Hexo site deployed with hexo deploy. A null post URL template or tags key
    // keeps the saved one (Zola and Astro set the tags key). Astro also sets the date, description
    // and image keys, read from its content schema; branch and draft stay.
    async saveSetup(
      userId,
      {
        generator,
        contentDir,
        pathTemplate,
        frontMatter,
        imageDir,
        imageUrl,
        extraFrontMatter,
        urlTemplate,
        siteSkipsDrafts,
        hexoDeploys,
        tagsKey,
        dateKey,
        descriptionKey,
        imageKey,
      },
    ) {
      await db().query(
        `UPDATE settings SET generator = $2, content_dir = $3, path_template = $4,
           front_matter = $5, image_dir = $6, image_url = $7, extra_front_matter = $8::jsonb,
           url_template = COALESCE($9, url_template), site_skips_drafts = $10, hexo_deploys = $11,
           tags_key = COALESCE($12, tags_key), date_key = COALESCE($13, date_key),
           description_key = CASE WHEN $2 = 'astro' THEN $14 ELSE description_key END,
           image_key = $15,
           required_keys = ${keepKeysUnlessSiteChanges("$2", "$3")}
         WHERE user_id = $1`,
        [
          userId,
          generator,
          contentDir,
          pathTemplate || null,
          frontMatter,
          imageDir || null,
          imageUrl || null,
          extraFrontMatter?.length ? JSON.stringify(extraFrontMatter) : null,
          urlTemplate || null,
          Boolean(siteSkipsDrafts),
          Boolean(hexoDeploys),
          tagsKey || null,
          dateKey || null,
          descriptionKey || null,
          imageKey || null,
        ],
      );
    },

    // The content schema's image key from "Check against my posts", or null for none
    async saveImageKey(userId, imageKey) {
      await db().query("UPDATE settings SET image_key = $2 WHERE user_id = $1", [
        userId,
        imageKey || null,
      ]);
    },

    // A new installation forgets the repo picked from the old one
    async saveInstallation(userId, installationId) {
      await db().query(
        `INSERT INTO settings (user_id, installation_id) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE
           SET installation_id = EXCLUDED.installation_id, repo_id = NULL, repo_full_name = NULL,
             required_keys = NULL`,
        [userId, installationId],
      );
    },

    async saveRepo(userId, { id, fullName }) {
      // Another repo clears the required keys found in the old one
      await db().query(
        `UPDATE settings SET repo_id = $2, repo_full_name = $3,
           required_keys = CASE WHEN repo_id IS DISTINCT FROM $2 THEN NULL ELSE required_keys END
         WHERE user_id = $1`,
        [userId, id, fullName],
      );
    },

    // The App was uninstalled or suspended: whoever used it has no installation or repo now
    async clearInstallation(installationId) {
      await db().query(
        `UPDATE settings SET installation_id = NULL, repo_id = NULL, repo_full_name = NULL,
           required_keys = NULL
         WHERE installation_id = $1`,
        [installationId],
      );
    },

    // Repos were taken out of the installation: forget the selected one if it was among them
    async removeRepos(installationId, repoIds) {
      if (!repoIds.length) return;
      await db().query(
        `UPDATE settings SET repo_id = NULL, repo_full_name = NULL, required_keys = NULL
         WHERE installation_id = $1 AND repo_id = ANY($2::bigint[])`,
        [installationId, repoIds.map(String)],
      );
    },
  };
}

module.exports = { createSettings, OPENROUTER_KEY_FIELD };
