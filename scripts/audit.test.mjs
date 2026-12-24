import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALLOWLIST_PATH,
  advisories,
  allowlistErrors,
  evaluate,
  formatResult,
  ghsaId,
  registryError,
} from "./audit.mjs";

const TODAY = "2026-12-24";

const advisory = (overrides = {}) => ({
  source: 1,
  name: "zod",
  dependency: "zod",
  title: "Zod can exhaust memory",
  url: "https://github.com/advisories/GHSA-mrhx-c7xc-m3w5",
  severity: "high",
  range: "<4.6.6",
  ...overrides,
});

const report = (...vias) => {
  const vulnerabilities = {};
  for (const via of vias) {
    vulnerabilities[via.name] = { name: via.name, severity: via.severity, via: [via] };
  }
  return { auditReportVersion: 2, vulnerabilities, metadata: {} };
};

const allowance = (overrides = {}) => ({
  ghsa: "GHSA-mrhx-c7xc-m3w5",
  package: "zod",
  reason: "No zod 4 in atproto yet (#82)",
  reviewBy: "2027-02-22",
  ...overrides,
});

describe("evaluate", () => {
  it("passes a clean report", () => {
    const result = evaluate(report(), [], TODAY);
    expect(result.ok).toBe(true);
    expect(result.blocking).toEqual([]);
    expect(formatResult(result)).toMatch(/no unaccepted/);
  });

  it("passes an allowed advisory before its review-by date", () => {
    const result = evaluate(report(advisory()), [allowance()], TODAY);
    expect(result.ok).toBe(true);
    expect(result.allowed).toHaveLength(1);
    expect(formatResult(result)).toMatch(/allowed until 2027-02-22: GHSA-mrhx-c7xc-m3w5/);
  });

  it("passes on the review-by date itself", () => {
    expect(evaluate(report(advisory()), [allowance({ reviewBy: TODAY })], TODAY).ok).toBe(true);
  });

  it("fails an expired allowance, even when the advisory is gone", () => {
    const old = allowance({ reviewBy: "2026-12-23" });
    const withAdvisory = evaluate(report(advisory()), [old], TODAY);
    expect(withAdvisory.ok).toBe(false);
    expect(withAdvisory.expired).toEqual([old]);
    expect(withAdvisory.blocking).toHaveLength(1);
    expect(formatResult(withAdvisory)).toMatch(/EXPIRED: the allowance for GHSA-mrhx-c7xc-m3w5/);

    const without = evaluate(report(), [old], TODAY);
    expect(without.ok).toBe(false);
    expect(without.expired).toEqual([old]);
  });

  it("fails a new high advisory", () => {
    const fresh = advisory({
      name: "left-pad",
      url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
      title: "Bad pad",
    });
    const result = evaluate(report(advisory(), fresh), [allowance()], TODAY);
    expect(result.ok).toBe(false);
    expect(result.blocking.map((a) => a.id)).toEqual(["GHSA-aaaa-bbbb-cccc"]);
    expect(formatResult(result)).toMatch(/BLOCKING: GHSA-aaaa-bbbb-cccc \(high\) in left-pad/);
  });

  it("fails a critical advisory", () => {
    expect(evaluate(report(advisory({ severity: "critical" })), [], TODAY).ok).toBe(false);
  });

  it("does not let an allowance for one package cover another", () => {
    const result = evaluate(report(advisory({ name: "other" })), [allowance()], TODAY);
    expect(result.ok).toBe(false);
  });

  it("ignores moderate and low advisories", () => {
    const result = evaluate(
      report(advisory({ severity: "moderate" }), advisory({ name: "x", severity: "low" })),
      [],
      TODAY,
    );
    expect(result.ok).toBe(true);
    expect(result.blocking).toEqual([]);
  });
});

describe("advisories", () => {
  it("skips packages that are only affected through another package, and dedupes", () => {
    const zod = advisory();
    const found = advisories({
      vulnerabilities: {
        zod: { name: "zod", via: [zod] },
        "@atproto/did": { name: "@atproto/did", via: ["zod"] },
        again: { name: "again", via: [zod] },
      },
    });
    expect(found).toEqual([
      {
        id: "GHSA-mrhx-c7xc-m3w5",
        package: "zod",
        severity: "high",
        title: zod.title,
        url: zod.url,
      },
    ]);
  });

  it("falls back to the npm advisory number without a GHSA url", () => {
    expect(ghsaId({ url: "https://example.com/1" })).toBeNull();
    expect(advisories(report(advisory({ url: undefined, source: 42 })))[0].id).toBe("npm-42");
  });
});

describe("registryError", () => {
  it("reports npm's error object when the registry is unreachable", () => {
    const stdout = JSON.stringify({
      error: { code: "ENOTFOUND", summary: "request to https://registry.npmjs.org failed" },
    });
    expect(registryError(stdout)).toBe("ENOTFOUND: request to https://registry.npmjs.org failed");
  });

  it("reports an error given as a string or without details", () => {
    expect(registryError(JSON.stringify({ error: "audit endpoint down\nmore" }))).toBe(
      "audit endpoint down",
    );
    expect(registryError(JSON.stringify({ error: {} }))).toBe("npm audit returned an error");
  });

  it("reports output that is not JSON or not a report", () => {
    expect(registryError("")).toMatch(/did not return JSON/);
    expect(registryError("{}")).toMatch(/without vulnerabilities/);
  });

  it("accepts a real report", () => {
    expect(registryError(JSON.stringify(report()))).toBeNull();
  });
});

describe("allowlistErrors", () => {
  it("accepts complete entries", () => {
    expect(allowlistErrors([allowance()])).toEqual([]);
  });

  it("rejects missing fields and bad dates", () => {
    expect(allowlistErrors({})).toEqual(["audit-allowlist.json must be a JSON array"]);
    expect(allowlistErrors([null])).toEqual(["audit-allowlist.json entry 1 must be an object"]);
    expect(allowlistErrors([allowance({ reason: "" })])).toEqual([
      'audit-allowlist.json entry 1 needs a "reason"',
    ]);
    expect(allowlistErrors([allowance({ reviewBy: "soon" })])).toEqual([
      'audit-allowlist.json entry 1 "reviewBy" must be a date like 2027-01-31',
    ]);
  });

  it("passes for the checked-in allowlist", () => {
    const entries = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
    expect(allowlistErrors(entries)).toEqual([]);
    expect(entries.find((e) => e.package === "zod").reason).toMatch(/issues\/82/);
  });
});
