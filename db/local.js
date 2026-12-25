const fs = require("node:fs");
const { migrate } = require("./migrate");
const { setLocalPool } = require("./pool");

// Running it for yourself: with no DATABASE_URL outside production, Homepost keeps its data in
// an embedded Postgres (PGlite, compiled to WebAssembly) in the data folder. Production never
// loads PGlite: an empty DATABASE_URL there behaves as it always has.
/** @param {{ database_url?: string, production?: boolean }} config */
function usesLocalDatabase(config) {
  return !config.database_url && !config.production;
}

// PGlite through a pool of its one connection (db/pglite.js). dataDir "memory://" keeps it in
// memory, for the tests.
/** @param {string} dataDir */
async function openPGlitePool(dataDir) {
  // Required here, not at the top, so nothing loads PGlite unless local mode asks for it
  const { openPGlite } = require("./pglite");
  return openPGlite(dataDir);
}

// Opens the data folder's database, applies pending migrations and makes it the app's pool
// (getPool() without a URL). Call it before requiring app.js, and before listening.
/**
 * @param {{ dataDir: string, log?: (message: string) => void }} options
 */
async function openLocalDatabase({ dataDir, log = () => {} }) {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = await openPGlitePool(dataDir);
  try {
    const client = await db.pool.connect();
    try {
      await migrate(client);
    } finally {
      client.release();
    }
  } catch (err) {
    await db.close();
    throw err;
  }
  setLocalPool(db.pool);
  log(`Homepost data is in ${dataDir} (embedded Postgres; set DATABASE_URL to use your own)`);
  return {
    pool: db.pool,
    async close() {
      setLocalPool(null);
      await db.close();
    },
  };
}

module.exports = { usesLocalDatabase, openPGlitePool, openLocalDatabase };
