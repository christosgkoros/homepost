import { describe, expect, it } from "vitest";
import {
  activeAgentPrs,
  buildPrompt,
  ciVerdict,
  dependencies,
  MAX_CHANGED_LINES,
  mergeBlocker,
  nextIssue,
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
    expect(ciVerdict([c("check", "pending"), c("e2e", "pending")])).toBe(null);
    expect(ciVerdict([c("check", "cancel"), c("e2e", "pass")])).toBe(null);
  });

  it("passes only when both check and e2e pass, ignoring other checks", () => {
    expect(ciVerdict([c("check", "pass"), c("e2e", "pass"), c("CodeQL", "fail")])).toBe("pass");
  });

  it("waits for the other job while one has passed", () => {
    expect(ciVerdict([c("check", "pass")])).toBe(null);
    expect(ciVerdict([c("check", "pass"), c("e2e", "pending")])).toBe(null);
    expect(ciVerdict([c("e2e", "pass"), c("check", "pending")])).toBe(null);
  });

  it("fails when either job fails, even while the other is pending", () => {
    expect(ciVerdict([c("check", "fail"), c("e2e", "pass")])).toBe("fail");
    expect(ciVerdict([c("check", "pass"), c("e2e", "fail")])).toBe("fail");
    expect(ciVerdict([c("check", "pending"), c("e2e", "fail")])).toBe("fail");
  });
});

describe("dependencies", () => {
  it("reads issue numbers from Depends on lines only", () => {
    const body = "See #3 for background.\n\nDepends on #13 and #18.\ndepends on #19";
    expect(dependencies(body)).toEqual([13, 18, 19]);
    expect(dependencies("Related to #4")).toEqual([]);
    expect(
      dependencies("Part 2 (#55 is the first, #57 the third). Depends on #18 and #55."),
    ).toEqual([18, 55]);
    expect(dependencies(undefined)).toEqual([]);
  });
});

describe("nextIssue", () => {
  const issue = (number, createdAt, extra = {}) => ({
    number,
    createdAt,
    author: { login: "me" },
    labels: [{ name: "task" }],
    body: "",
    ...extra,
  });
  const ctx = (overrides = {}) => ({
    owner: "me",
    openNumbers: [10, 11, 12],
    agentBranches: [],
    ...overrides,
  });

  it("picks the oldest eligible task", () => {
    const issues = [issue(12, "2026-12-03"), issue(10, "2026-12-01"), issue(11, "2026-12-02")];
    expect(nextIssue(issues, ctx())).toBe(10);
  });

  it("skips held, in-progress, other people's and non-task issues", () => {
    const issues = [
      issue(1, "2026-12-01", { labels: [{ name: "task" }, { name: "needs-human" }] }),
      issue(2, "2026-12-02", { labels: [{ name: "task" }, { name: "agent:working" }] }),
      issue(3, "2026-12-03", { author: { login: "someone" } }),
      issue(4, "2026-12-04", { labels: [{ name: "bug" }] }),
      issue(5, "2026-12-05"),
    ];
    expect(nextIssue(issues, ctx())).toBe(5);
  });

  it("skips issues with an open agent PR or held earlier in this run", () => {
    const issues = [issue(1, "2026-12-01"), issue(2, "2026-12-02"), issue(3, "2026-12-03")];
    expect(
      nextIssue(issues, ctx({ agentBranches: ["agent/issue-1-99"], skip: new Set([2]) })),
    ).toBe(3);
  });

  it("does not mistake issue 1 for issue 12 when matching agent branches", () => {
    expect(nextIssue([issue(1, "2026-12-01")], ctx({ agentBranches: ["agent/issue-12-5"] }))).toBe(
      1,
    );
  });

  it("waits for open dependencies", () => {
    const issues = [
      issue(14, "2026-12-01", { body: "## Notes\n\nDepends on #13." }),
      issue(19, "2026-12-02"),
    ];
    expect(nextIssue(issues, ctx({ openNumbers: [13, 14, 19] }))).toBe(19);
    expect(nextIssue(issues, ctx({ openNumbers: [14, 19] }))).toBe(14);
  });

  it("returns null when nothing is eligible", () => {
    expect(nextIssue([], ctx())).toBe(null);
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
