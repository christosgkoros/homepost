const fs = require("node:fs/promises");
const path = require("node:path");

const MIGRATIONS_DIR = path.join(__dirname, "..", "migrations");
// Any fixed number works; it only has to be the same for every runner of this app
const LOCK_ID = 7_351_206;

// The .sql files in dir, in the order they run (by name, so prefix them 001_, 002_, ...)
async function listMigrations(dir = MIGRATIONS_DIR) {
  const files = await fs.readdir(dir);
  return files.filter((file) => file.endsWith(".sql")).sort();
}

// Runs every migration not yet recorded in schema_migrations, each in its own transaction.
// An advisory lock keeps two instances starting at once from running the same migration twice.
/**
 * @param {{ query: Function }} client
 * @param {{ dir?: string, log?: (message: string) => void }} [options]
 */
async function migrate(client, { dir = MIGRATIONS_DIR, log = () => {} } = {}) {
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        run_at timestamptz NOT NULL DEFAULT now()
      )`,
    );
    const { rows } = await client.query("SELECT name FROM schema_migrations");
    const done = new Set(rows.map((row) => row.name));
    const applied = [];

    for (const name of await listMigrations(dir)) {
      if (done.has(name)) continue;
      const sql = await fs.readFile(path.join(dir, name), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${name} failed: ${err.message}`, { cause: err });
      }
      log(`Applied ${name}`);
      applied.push(name);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}

module.exports = { listMigrations, migrate, MIGRATIONS_DIR };

// npm run db:migrate
if (require.main === module) {
  const { Client } = require("pg");
  const config = require("../config");

  (async () => {
    if (!config.database_url) {
      throw new Error("DATABASE_URL is not set");
    }
    const client = new Client({ connectionString: config.database_url });
    await client.connect();
    try {
      const applied = await migrate(client, { log: console.log });
      console.log(applied.length ? `${applied.length} migration(s) applied` : "Up to date");
    } finally {
      await client.end();
    }
  })().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
