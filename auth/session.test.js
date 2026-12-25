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
      cookie: { httpOnly: true, secure: "auto", sameSite: "lax" },
    });
  });

  it("marks the cookie secure on https requests outside production", async () => {
    const express = (await import("express")).default;
    const request = (await import("supertest")).default;
    const app = express();
    app.set("trust proxy", 1);
    app.use(session(sessionOptions({ secret: "s", production: false })));
    app.get("/", (req, res) => {
      req.session.seen = true;
      res.end();
    });
    const https = await request(app).get("/").set("X-Forwarded-Proto", "https");
    expect(https.headers["set-cookie"][0]).toMatch(/; Secure/);
    const http = await request(app).get("/");
    expect(http.headers["set-cookie"][0]).not.toMatch(/; Secure/);
  });

  // views/privacy.pug names the cookie and says it lasts until the browser closes
  it("uses the default connect.sid name and a browser-session cookie", () => {
    const options = sessionOptions({ secret: "s", production: true });
    expect(options.name).toBeUndefined();
    expect(options.cookie.maxAge).toBeUndefined();
    expect(options.cookie.expires).toBeUndefined();
  });

  it("marks the cookie secure in local mode behind an https PUBLIC_URL, even on http", async () => {
    const options = sessionOptions({
      secret: "s",
      production: false,
      publicUrl: "https://laptop.tail1234.ts.net",
    });
    expect(options.cookie.secure).toBe(true);
    expect(
      sessionOptions({ secret: "s", production: false, publicUrl: "http://192.168.1.5:3000" })
        .cookie.secure,
    ).toBe("auto");

    const express = (await import("express")).default;
    const request = (await import("supertest")).default;
    const app = express();
    app.set("trust proxy", 1);
    app.use(session(options));
    app.get("/", (req, res) => {
      req.session.seen = true;
      res.end();
    });
    // Tailscale Serve forwards https requests with X-Forwarded-Proto
    const https = await request(app).get("/").set("X-Forwarded-Proto", "https");
    expect(https.headers["set-cookie"][0]).toMatch(/; Secure/);
    // a Secure cookie is never sent over plain http, so none is set there
    const http = await request(app).get("/");
    expect(http.headers["set-cookie"]).toBeUndefined();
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
