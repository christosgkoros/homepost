const { Pool } = require("pg");

// One connection pool per process, shared by the session store and the routes
let pool;
// The embedded Postgres (PGlite) pool, set by db/local.js when DATABASE_URL is empty outside production
let localPool;

// The pool for databaseUrl. Without one, the local PGlite pool if it was opened, else null.
/** @param {string} [databaseUrl] */
function getPool(databaseUrl) {
  if (!databaseUrl) return localPool ?? null;
  if (!pool) {
    pool = new Pool({ connectionString: databaseUrl });
    // An idle client losing its connection must not crash the app; pg reconnects on the next query
    pool.on("error", (err) => console.error(`Postgres pool error: ${err.message}`));
  }
  return pool;
}

// Used by db/local.js; null clears it again. The PGlite pool (db/pglite.js) has the part of
// pg.Pool's interface the app uses.
/** @param {any} value */
function setLocalPool(value) {
  localPool = value ?? undefined;
}

module.exports = { getPool, setLocalPool };
