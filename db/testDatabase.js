// For the database tests: a migrated database to run against. With TEST_DATABASE_URL (CI, or
// npm run db:up) it is a throwaway schema in that Postgres; without it, an in-memory PGlite
// (db/pglite.js), so the tests never skip. Only tests load this file.
const pg = require("pg");
const { migrate } = require("./migrate");

/**
 * @param {string} name a short name for the schema, such as "users"
 * @param {{ migrated?: boolean }} [options] migrated: false leaves the database empty
 */
async function openTestDatabase(name, { migrated = true } = {}) {
  const url = process.env.TEST_DATABASE_URL;
  let db;
  if (url) {
    const schema = `test_${name}_${process.pid}_${Date.now()}`;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    db = {
      engine: "Postgres",
      schema,
      pool,
      async close() {
        await pool.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
      },
    };
  } else {
    // Required here, so a run against Postgres never loads PGlite
    const { openPGlite } = require("./pglite");
    const { pool, close } = await openPGlite("memory://");
    db = { engine: "PGlite", schema: "public", pool, close };
  }
  if (migrated) {
    const client = await db.pool.connect();
    try {
      await migrate(client);
    } finally {
      client.release();
    }
  }
  return db;
}

module.exports = { openTestDatabase };
