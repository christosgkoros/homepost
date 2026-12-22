import { describe, expect, it } from "vitest";
import session from "express-session";
import { createSessionStore, sessionOptions, PgStore } from "./session.js";

describe("sessionOptions", () => {
  it("sets a httpOnly, lax cookie and does not save empty sessions", () => {
    const options = sessionOptions({ secret: "s", production: false });
    expect(options).toMatchObject({
      secret: "s",
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, secure: false, sameSite: "lax" },
    });
  });

  it("marks the cookie secure in production", () => {
    expect(sessionOptions({ secret: "s", production: true }).cookie.secure).toBe(true);
  });

  it("leaves the store unset without a database, so express-session uses its MemoryStore", () => {
    const options = sessionOptions({ secret: "s", store: createSessionStore(null) });
    expect(options.store).toBeUndefined();
  });
});

describe("createSessionStore", () => {
  it("returns a Postgres store using the given pool and the migrated session table", () => {
    const pool = { query: () => Promise.resolve({ rows: [] }) };
    const store = createSessionStore(pool);
    try {
      expect(store).toBeInstanceOf(PgStore);
      expect(store).toBeInstanceOf(session.Store);
    } finally {
      store.close();
    }
  });
});
