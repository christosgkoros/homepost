import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { bareTooManyRequests } = require("./rateLimit");

describe("bareTooManyRequests", () => {
  it("drains the unread body and answers a bare 429", () => {
    const req = { resume: vi.fn() };
    const res = { status: vi.fn(() => res), end: vi.fn() };
    bareTooManyRequests(req, res);
    expect(req.resume).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.end).toHaveBeenCalled();
  });
});
