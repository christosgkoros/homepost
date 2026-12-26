import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { createRequestLogger } = require("./requestLog");

async function logLine(production) {
  const lines = [];
  const stream = { write: (line) => lines.push(line) };
  const app = express();
  app.use(createRequestLogger({ production, stream }));
  app.get("/auth/github/callback", (req, res) => res.send("ok"));
  await request(app)
    .get("/auth/github/callback?code=secret-code&state=secret-state")
    .set("User-Agent", "test-agent")
    .set("Referer", "https://example.com/from")
    .set("Cookie", "connect.sid=secret-cookie");
  //morgan writes when the response finishes; let that run
  await new Promise((resolve) => setImmediate(resolve));
  expect(lines).toHaveLength(1);
  return lines[0];
}

describe("createRequestLogger", () => {
  for (const production of [true, false]) {
    it(`logs the path without the query string (production: ${production})`, async () => {
      const line = await logLine(production);
      expect(line).toContain("/auth/github/callback");
      expect(line).not.toContain("?");
      expect(line).not.toContain("secret-code");
      expect(line).not.toContain("secret-state");
    });
  }

  it("writes one plain production line: method, path, status, time and length", async () => {
    const line = await logLine(true);
    expect(line).not.toContain("\x1b");
    expect(line).toMatch(/^GET \/auth\/github\/callback 200 \d+(\.\d+)? ms - 2\n$/);
    expect(line).not.toMatch(/127\.0\.0\.1|::1|::ffff/);
    expect(line).not.toContain("test-agent");
    expect(line).not.toContain("example.com");
    expect(line).not.toContain("secret-cookie");
  });

  it("keeps the coloured dev format outside production", async () => {
    const line = await logLine(false);
    expect(line).toContain("\x1b[32m200\x1b[0m");
    expect(line).toMatch(/GET \/auth\/github\/callback .*\d ms - 2/);
  });
});
