const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");

const PgStore = connectPgSimple(session);

// Sessions in Postgres, in the session table created by the migrations.
// Without a pool there is no store, so express-session falls back to its MemoryStore.
function createSessionStore(pool) {
  if (!pool) return undefined;
  return new PgStore({ pool, tableName: "session", createTableIfMissing: false });
}

// publicUrl is PUBLIC_URL. When it is https, such as a Tailscale Serve address for a local
// install, Homepost is used through it, so the cookie is Secure in local mode too.
function sessionOptions({ secret, store, production, publicUrl = "" }) {
  return {
    secret,
    store,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      // Always Secure in production or behind an https PUBLIC_URL. Elsewhere "auto" still marks
      // it Secure on any https request (trust proxy is set, so that includes Cloud Run) and
      // allows http on localhost.
      secure: production || publicUrl.startsWith("https://") ? true : "auto",
      sameSite: "lax",
    },
  };
}

module.exports = { createSessionStore, sessionOptions, PgStore };
