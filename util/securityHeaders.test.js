import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { securityHeaders, CSP } = require("./securityHeaders");

const appWith = (options) => {
  const app = express();
  app.use(securityHeaders(options));
  app.get("/", (req, res) => res.send("ok"));
  return app;
};

describe("securityHeaders", () => {
  it("sets a strict CSP and frame, sniffing and referrer protection", async () => {
    const res = await request(appWith({ production: false })).get("/");
    const csp = res.headers["content-security-policy"];
    expect(csp).toBe(CSP);
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' blob: https://avatars.githubusercontent.com",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp.split("; ")).toContain(directive);
    }
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|form-action/);
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });

  it("sets HSTS in production", async () => {
    const res = await request(appWith({ production: true })).get("/");
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
  });

  it("never sets HSTS outside production, where the app may be plain HTTP", async () => {
    const res = await request(appWith({ production: false })).get("/");
    expect(res.headers["strict-transport-security"]).toBeUndefined();
  });
});

// The CSP allows no inline code, so a view that gains some would break in the browser
describe("views have no inline scripts, styles or event handlers", () => {
  const viewsDir = path.join(import.meta.dirname, "..", "views");
  const files = fs
    .readdirSync(viewsDir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".pug"));

  const problems = (source) =>
    source.split("\n").flatMap((line, i) => {
      const where = `line ${i + 1}: ${line.trim()}`;
      const found = [];
      if (/^\s*script\b/.test(line) && !/\bsrc\s*=/.test(line))
        found.push(`inline script, ${where}`);
      if (/^\s*style(\b|$)/.test(line)) found.push(`style block, ${where}`);
      if (/[(\s,]on[a-z]+\s*=/i.test(line)) found.push(`on* handler, ${where}`);
      if (/[(\s,]style\s*=/i.test(line)) found.push(`style attribute, ${where}`);
      return found;
    });

  it("finds the views", () => {
    expect(files).toContain("layout.pug");
    expect(files.some((f) => f.startsWith("mixins"))).toBe(true);
  });

  it.each(files)("%s", (file) => {
    expect(problems(fs.readFileSync(path.join(viewsDir, file), "utf8"))).toEqual([]);
  });

  it("catches each kind of inline code", () => {
    expect(problems("  script.\n    alert(1)")).toHaveLength(1);
    expect(problems("  script alert(1)")).toHaveLength(1);
    expect(problems('  script(src="/a.js" defer)')).toEqual([]);
    expect(problems("  style.\n    p { color: red }")).toHaveLength(1);
    expect(problems('  button(type="button" onclick="go()") Go')).toHaveLength(1);
    expect(problems('  p(style="color: red") Hi')).toHaveLength(1);
    expect(problems('  p(class="x") Hi')).toEqual([]);
  });
});
