import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { csrfProtection } = require("./csrf");

// One shared session; x-test-user signs the request in
function buildApp({ session = {} } = {}) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.session = session;
    req.user = req.get("x-test-user") ? { id: "1" } : undefined;
    next();
  });
  app.use(csrfProtection);
  app.get("/token", (req, res) => res.send(res.locals.csrfToken || ""));
  app.post("/thing", (req, res) => res.send("done"));
  // eslint-disable-next-line no-unused-vars -- Express spots error handlers by their four parameters
  app.use((err, req, res, next) => res.status(err.status || 500).send(err.message));
  return app;
}

describe("csrfProtection", () => {
  it("gives a signed-in session a token and accepts it from the form or the header", async () => {
    const app = buildApp();
    const token = (await request(app).get("/token").set("x-test-user", "1")).text;
    expect(token).toMatch(/^[\w-]{43}$/);
    // The same token for the rest of the session
    expect((await request(app).get("/token").set("x-test-user", "1")).text).toBe(token);

    const form = await request(app).post("/thing").type("form").send({ _csrf: token });
    expect(form.status).toBe(200);
    expect((await request(app).post("/thing").set("X-CSRF-Token", token)).status).toBe(200);
  });

  it("gives each session its own token", async () => {
    const a = buildApp();
    const b = buildApp();
    const tokenA = (await request(a).get("/token").set("x-test-user", "1")).text;
    const tokenB = (await request(b).get("/token").set("x-test-user", "1")).text;
    expect(tokenA).not.toBe(tokenB);
    expect((await request(b).post("/thing").set("X-CSRF-Token", tokenA)).status).toBe(403);
  });

  it("rejects a missing or wrong token with 403", async () => {
    const app = buildApp();
    const token = (await request(app).get("/token").set("x-test-user", "1")).text;

    const missing = await request(app).post("/thing").type("form").send({ note: "hi" });
    expect(missing.status).toBe(403);
    expect(missing.text).toContain("Reload the page");
    const longer = await request(app)
      .post("/thing")
      .type("form")
      .send({ _csrf: `${token}x` });
    expect(longer.status).toBe(403);
    const sameLength = await request(app)
      .post("/thing")
      .type("form")
      .send({ _csrf: "a".repeat(43) });
    expect(sameLength.status).toBe(403);
    // Not a string: a repeated field or a JSON value
    const repeated = await request(app).post("/thing").type("form").send(`_csrf=${token}&_csrf=x`);
    expect(repeated.status).toBe(403);
    const json = await request(app)
      .post("/thing")
      .send({ _csrf: [token] });
    expect(json.status).toBe(403);
  });

  it("rejects POSTs from a session without a token, and gives signed-out visitors none", async () => {
    const app = buildApp();
    expect((await request(app).get("/token")).text).toBe("");
    expect((await request(app).post("/thing").type("form").send({ _csrf: "" })).status).toBe(403);
    expect((await request(app).post("/thing")).status).toBe(403);
  });

  it("fails loudly without a session", async () => {
    const app = express();
    app.use(csrfProtection);
    app.get("/", (req, res) => res.send("ok"));
    // eslint-disable-next-line no-unused-vars -- Express spots error handlers by their four parameters
    app.use((err, req, res, next) => res.status(500).send(err.message));
    const res = await request(app).get("/");
    expect(res.status).toBe(500);
    expect(res.text).toContain("needs a session");
  });
});
