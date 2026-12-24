#!/usr/bin/env node
// Fails on high or critical advisories in production dependencies, unless
// audit-allowlist.json accepts them until a review-by date.
//
//   npm run audit
//
// Runs `npm audit --omit=dev --json` and reads its report; no dependencies.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BLOCKING_SEVERITIES = new Set(["high", "critical"]);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ALLOWLIST_PATH = join(ROOT, "audit-allowlist.json");
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// "https://github.com/advisories/GHSA-xxxx-xxxx-xxxx" -> "GHSA-xxxx-xxxx-xxxx"
export function ghsaId(advisory) {
  const match = /GHSA(-[0-9a-z]{4}){3}/i.exec(advisory.url ?? "");
  return match ? match[0] : null;
}

// Every distinct advisory in an `npm audit --json` report (v2). Packages that
// are only affected through another package list it by name in `via`; the
// advisory itself appears under the package it was filed against.
export function advisories(report) {
  const found = new Map();
  for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via ?? []) {
      if (typeof via !== "object" || via === null) continue;
      const id = ghsaId(via) ?? `npm-${via.source}`;
      const key = `${id} ${via.name}`;
      if (!found.has(key)) {
        found.set(key, {
          id,
          package: via.name,
          severity: via.severity,
          title: via.title,
          url: via.url,
        });
      }
    }
  }
  return [...found.values()];
}

// Problems with the allowlist file itself, as messages.
export function allowlistErrors(allowlist) {
  if (!Array.isArray(allowlist)) return ["audit-allowlist.json must be a JSON array"];
  const errors = [];
  allowlist.forEach((entry, i) => {
    const where = `audit-allowlist.json entry ${i + 1}`;
    if (typeof entry !== "object" || entry === null) {
      errors.push(`${where} must be an object`);
      return;
    }
    for (const field of ["ghsa", "package", "reason", "reviewBy"]) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") {
        errors.push(`${where} needs a "${field}"`);
      }
    }
    if (typeof entry.reviewBy === "string" && !DATE.test(entry.reviewBy)) {
      errors.push(`${where} "reviewBy" must be a date like 2027-01-31`);
    }
  });
  return errors;
}

// Decides the audit. `today` is "YYYY-MM-DD". Returns the blocking advisories,
// the expired allowances, and the advisories that are allowed for now.
export function evaluate(report, allowlist, today) {
  const expired = allowlist.filter((entry) => entry.reviewBy < today);
  const allowed = [];
  const blocking = [];
  for (const advisory of advisories(report)) {
    if (!BLOCKING_SEVERITIES.has(advisory.severity)) continue;
    const entry = allowlist.find(
      (e) => e.ghsa.toUpperCase() === advisory.id.toUpperCase() && e.package === advisory.package,
    );
    if (entry && entry.reviewBy >= today) allowed.push({ advisory, entry });
    else blocking.push(advisory);
  }
  return { blocking, expired, allowed, ok: blocking.length === 0 && expired.length === 0 };
}

// npm prints `{ "error": { "code", "summary" } }` when it can't reach the
// registry. Returns a message for that case, or null for a real report.
export function registryError(stdout) {
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    return "npm audit did not return JSON";
  }
  if (report && typeof report === "object" && report.error) {
    if (typeof report.error === "string") return report.error.trim().split("\n")[0];
    const { code, summary, message, detail } = report.error;
    const text = [summary, message, detail].find((s) => typeof s === "string" && s.trim());
    return (
      [code, text?.trim().split("\n")[0]].filter(Boolean).join(": ") ||
      "npm audit returned an error"
    );
  }
  if (!report || typeof report !== "object" || !report.vulnerabilities) {
    return "npm audit returned a report without vulnerabilities";
  }
  return null;
}

export function formatResult({ blocking, expired, allowed }) {
  const lines = [];
  for (const { advisory, entry } of allowed) {
    lines.push(
      `allowed until ${entry.reviewBy}: ${advisory.id} (${advisory.severity}) in ${advisory.package}`,
    );
  }
  for (const entry of expired) {
    lines.push(
      `EXPIRED: the allowance for ${entry.ghsa} in ${entry.package} was due for review on ${entry.reviewBy}. ` +
        "Fix the advisory, or review it and move the date in audit-allowlist.json.",
    );
  }
  for (const advisory of blocking) {
    lines.push(
      `BLOCKING: ${advisory.id} (${advisory.severity}) in ${advisory.package}: ${advisory.title} ${advisory.url ?? ""}`.trim(),
    );
  }
  if (blocking.length > 0) {
    lines.push(
      "Upgrade the dependency, or accept the advisory in audit-allowlist.json (docs/development.md).",
    );
  }
  if (blocking.length === 0 && expired.length === 0) {
    lines.push("audit: no unaccepted high or critical advisories in production dependencies");
  }
  return lines.join("\n");
}

function main() {
  let allowlist;
  try {
    allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
  } catch (error) {
    console.error(`audit: cannot read audit-allowlist.json: ${error.message}`);
    return 1;
  }
  const errors = allowlistErrors(allowlist);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    return 1;
  }

  const result = spawnSync("npm", ["audit", "--omit=dev", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const failure = result.error ? result.error.message : registryError(result.stdout ?? "");
  if (failure) {
    // npm's own error lines, such as "npm error code ECONNREFUSED"
    const npmError = (result.stderr ?? "")
      .split("\n")
      .filter((line) => /^npm (error|ERR!)/.test(line))
      .slice(0, 3)
      .join("\n");
    console.error(
      `audit: could not get an audit report from the npm registry (${failure}).\n` +
        (npmError ? `${npmError}\n` : "") +
        "This is a network or registry problem, not a problem with the change. Run `npm run audit` again later.",
    );
    return 2;
  }

  const today = new Date().toISOString().slice(0, 10);
  const outcome = evaluate(JSON.parse(result.stdout), allowlist, today);
  const message = formatResult(outcome);
  if (outcome.ok) console.log(message);
  else console.error(message);
  return outcome.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
