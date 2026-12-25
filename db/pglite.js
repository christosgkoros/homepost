// A pg Pool look-alike over one PGlite instance: query(), connect() -> { query, release } and
// end(), which is all the app, the migrations and connect-pg-simple use. PGlite is a single
// connection, so a checked-out client holds it: pool.query() waits until release(), and a
// transaction never sees another request's queries.
//
// Loaded only by the database tests (db/testDatabase.js) and by db/local.js in local mode.
// Never require it from code that runs in production.
const { types } = require("pg");
const { PGlite } = require("@electric-sql/pglite");

// Parse values as pg does, so rows look the same on either database: int8 and numeric stay
// strings, bytea is a Buffer, dates and timestamps are Dates
const PG_PARSED = [20, 1700, 17, 1082, 1114, 1184];
const parsers = Object.fromEntries(PG_PARSED.map((oid) => [oid, types.getTypeParser(oid, "text")]));

// pg's result shape for one statement (the last one, for several in one string, as pg does)
function toResult(result = { rows: [], fields: [] }) {
  return {
    command: result.command,
    rows: result.rows,
    rowCount: result.rowCount ?? result.affectedRows ?? result.rows.length,
    fields: result.fields,
  };
}

/** @param {import("@electric-sql/pglite").PGlite} pglite */
function createPGlitePool(pglite) {
  let tail = Promise.resolve();

  // Waits for the connection; resolves with the function that hands it on
  function acquire() {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const ready = tail;
    tail = tail.then(() => held);
    return ready.then(() => release);
  }

  // Like pg: parameters use the extended protocol (one statement), none the simple protocol,
  // which runs several statements (the migrations)
  async function run(sql, params) {
    if (params?.length) {
      const values = params.map((value) => (value === undefined ? null : value));
      return toResult(await pglite.query(sql, values, { parsers }));
    }
    return toResult((await pglite.exec(sql, { parsers })).at(-1));
  }

  return {
    // pg's option, read by db/bluesky.js: a pool of one connection can't lock across queries
    options: { max: 1 },

    async query(sql, params) {
      const release = await acquire();
      try {
        return await run(sql, params);
      } finally {
        release();
      }
    },

    async connect() {
      const release = await acquire();
      let released = false;
      return {
        query: run,
        release() {
          if (released) return;
          released = true;
          // A client handed back mid-transaction must not leave the next caller inside it
          const rollback = pglite.isInTransaction()
            ? pglite.exec("ROLLBACK").catch((err) => {
                console.error(`Embedded Postgres rollback failed: ${err.message}`);
              })
            : Promise.resolve();
          rollback.then(release);
        },
      };
    },

    // The caller closes PGlite itself (openPGlite's close), after the last query
    async end() {
      await tail;
    },
  };
}

// dataDir "memory://" keeps it in memory, for the tests
/** @param {string} dataDir */
async function openPGlite(dataDir) {
  const pglite = await PGlite.create(dataDir);
  const pool = createPGlitePool(pglite);
  return {
    pool,
    async close() {
      await pool.end();
      await pglite.close();
    },
  };
}

module.exports = { openPGlite };
