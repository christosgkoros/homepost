import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const request = require("supertest");
// express-session needs a secret, and tests have no .env
require("../config").express_session_secret ||= "test-secret";
const app = require("../app");

// The real app: every state-changing route sits behind the CSRF check
describe("CSRF across the app", () => {
  it.each(["/", "/settings", "/setup", "/auth/logout"])(
    "rejects POST %s without the session's token",
    async (path) => {
      const res = await request(app).post(path).type("form").send({ _csrf: "forged" });
      expect(res.status).toBe(403);
      expect(res.text).toContain("Reload the page");
    },
  );
});
