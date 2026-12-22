const { Pool } = require("pg");

// One connection pool per process, shared by the session store and (later) the routes
let pool;

// The pool for databaseUrl, or null when no database is configured (local runs without Postgres)
function getPool(databaseUrl) {
  if (!databaseUrl) return null;
  if (!pool) {
    pool = new Pool({ connectionString: databaseUrl });
    // An idle client losing its connection must not crash the app; pg reconnects on the next query
    pool.on("error", (err) => console.error(`Postgres pool error: ${err.message}`));
  }
  return pool;
}

module.exports = { getPool };
