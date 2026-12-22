import { describe, expect, it } from "vitest";
import {
  activeAgentPrs,
  buildPrompt,
  ciVerdict,
  MAX_CHANGED_LINES,
  mergeBlocker,
} from "./agent-loop.mjs";

const pr = (overrides = {}) => ({
  number: 30,
  headRefName: "agent/issue-11-1",
  baseRefName: "main",
  isDraft: false,
  labels: [],
  ...overrides,
});
const file = (filename, additions = 1, deletions = 0, previous_filename) => ({
  filename,
  additions,
  deletions,
  previous_filename,
});

describe("mergeBlocker", () => {
  it("allows a small PR to main that touches app code", () => {
    expect(
      mergeBlocker(pr(), [file("util/formatting.js", 20, 5), file("util/x.test.js", 40)]),
    ).toBe(null);
  });

  it.each([".github/workflows/ci.yml", ".claude/hooks/guard.mjs"])(
    "holds a PR that changes %s",
    (name) => {
      expect(mergeBlocker(pr(), [file(name)])).toMatch(/only you change/);
    },
  );

  it.each([
    "Dockerfile",
    ".dockerignore",
    "CLAUDE.md",
    "LICENSE",
    "scripts/agent-loop.mjs",
    ".nvmrc",
  ])("holds a PR that changes %s", (name) => {
    expect(mergeBlocker(pr(), [file(name)])).toMatch(/only you change/);
  });

  it("matches protected files exactly, not by prefix", () => {
    expect(mergeBlocker(pr(), [file("docs/Dockerfile.md"), file("CLAUDE.md.bak")])).toBe(null);
  });

  it("holds a rename away from a protected path", () => {
    expect(mergeBlocker(pr(), [file("old-guard.mjs", 0, 0, ".claude/hooks/guard.mjs")])).toMatch(
      /guard\.mjs/,
    );
  });

  it("holds a PR over the line limit, not counting the lockfile", () => {
    expect(mergeBlocker(pr(), [file("a.js", MAX_CHANGED_LINES + 1)])).toMatch(/lines/);
    expect(mergeBlocker(pr(), [file("a.js", 10), file("package-lock.json", 5000)])).toBe(null);
  });

  it("holds drafts, PRs to other branches and PRs labelled needs-human", () => {
    expect(mergeBlocker(pr({ isDraft: true }), [])).toMatch(/draft/);
    expect(mergeBlocker(pr({ baseRefName: "chore/x" }), [])).toMatch(/targets/);
    expect(mergeBlocker(pr({ labels: [{ name: "needs-human" }] }), [])).toMatch(/needs-human/);
  });
});

describe("ciVerdict", () => {
  const c = (name, bucket) => ({ name, bucket });

  it("waits while CI has not reported or is pending", () => {
    expect(ciVerdict([])).toBe(null);
    expect(ciVerdict([c("CodeQL", "pass")])).toBe(null);
    expect(ciVerdict([c("check", "pending")])).toBe(null);
    expect(ciVerdict([c("check", "cancel")])).toBe(null);
  });

  it("passes on a green check and ignores other checks", () => {
    expect(ciVerdict([c("check", "pass"), c("CodeQL", "fail")])).toBe("pass");
  });

  it("fails when the check fails", () => {
    expect(ciVerdict([c("check", "fail"), c("CodeQL", "pass")])).toBe("fail");
  });
});

describe("activeAgentPrs", () => {
  it("keeps agent branches that are not held", () => {
    const prs = [
      pr({ number: 1 }),
      pr({ number: 2, headRefName: "fix/secrets" }),
      pr({ number: 3, labels: [{ name: "needs-human" }] }),
    ];
    expect(activeAgentPrs(prs).map((p) => p.number)).toEqual([1]);
  });
});

describe("buildPrompt", () => {
  it("names the issue and branch and says how to stop", () => {
    const prompt = buildPrompt({ repo: "o/r", issue: 11, branch: "agent/issue-11-1" });
    expect(prompt).toContain("gh issue view 11");
    expect(prompt).toContain("git push -u origin agent/issue-11-1");
    expect(prompt).toContain("Closes #11");
    expect(prompt).toContain("gh issue comment 11");
  });
});
