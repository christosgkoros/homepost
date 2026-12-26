// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const guard = fileURLToPath(new URL("./guard.mjs", import.meta.url));

// A throwaway repo with `branch` checked out. The guard also blocks `git push` while main is
// checked out, so the tests must not depend on this checkout's branch (CI on main checks out main).
function repoOn(branch) {
  const dir = mkdtempSync(join(tmpdir(), "guard-"));
  execFileSync("git", ["init", "-q", "-b", branch, dir]);
  // rev-parse --abbrev-ref HEAD needs a commit to name the branch
  execFileSync("git", [
    ...["-C", dir, "-c", "user.name=guard-test", "-c", "user.email=guard-test@example.invalid"],
    ...["commit", "-q", "--allow-empty", "-m", "empty"],
  ]);
  return dir;
}
const featureRepo = repoOn("feat/x");

function run(input) {
  const { status, stderr } = spawnSync(process.execPath, [guard], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  return { status, stderr };
}

const bash = (command, cwd = featureRepo) =>
  run({ tool_name: "Bash", tool_input: { command }, cwd });

describe("guard: pushing while main is checked out", () => {
  const mainRepo = repoOn("main");

  it.each(["git push", "git push origin HEAD", "git push -u origin HEAD"])(
    "blocks %j on main",
    (command) => {
      const { status, stderr } = bash(command, mainRepo);
      expect(status).toBe(2);
      expect(stderr).toContain("main is checked out");
    },
  );

  it.each(["git push", "git push -u origin HEAD"])("allows %j on a feature branch", (command) => {
    expect(bash(command, featureRepo).status).toBe(0);
  });
});

describe("guard: pushes to main", () => {
  it.each([
    "git push origin main",
    "git push -u origin HEAD:main",
    'git push origin "main"',
    "git push origin refs/heads/main",
    "git push origin --delete main",
    "git -C ../app push origin master",
    "git status && git push origin main",
    "(cd app && git push origin main)",
    "FOO=1 git push origin main",
    "git push --all origin",
    "git push --mirror origin",
    "cat <<'EOF' > notes.txt\nhello\nEOF\ngit push origin main",
  ])("blocks %j", (command) => {
    const { status, stderr } = bash(command);
    expect(status).toBe(2);
    expect(stderr).toMatch(/main|every branch/);
  });

  it.each([
    "git push -u origin feat/x",
    "git push -u origin feat/main-menu",
    "git push -u origin main-menu",
    "git push -u origin feat/x && gh pr create --base main",
    'git commit -m "Block git push origin main"',
    "git commit -F - <<'EOF'\nNever git push origin main\nEOF",
    "git commit -m \"$(cat <<'EOF'\nDon't git push origin HEAD:main\nEOF\n)\"",
    'gh pr create --title "Allow push" --body "git push origin main is blocked"',
  ])("allows %j", (command) => {
    expect(bash(command).status).toBe(0);
  });
});

describe("guard: force-push", () => {
  it.each([
    "git push --force origin feat/x",
    "git push -f origin feat/x",
    "git push -uf origin feat/x",
    "git push --force-with-lease",
    "git push --force-with-lease=feat/x origin feat/x",
    "git push origin +feat/x",
    "echo ok; git push --force",
  ])("blocks %j", (command) => {
    const { status, stderr } = bash(command);
    expect(status).toBe(2);
    expect(stderr).toMatch(/force-push/);
  });

  it.each(['git commit -m "Never git push --force"', 'git log --grep "push -f"'])(
    "allows %j",
    (command) => {
      expect(bash(command).status).toBe(0);
    },
  );
});

describe("guard: other rules still apply", () => {
  it("blocks --no-verify", () => {
    expect(bash("git commit --no-verify -m x").status).toBe(2);
  });

  it("blocks reading .env", () => {
    expect(bash("cat .env").status).toBe(2);
    expect(run({ tool_name: "Read", tool_input: { file_path: "/repo/.env" } }).status).toBe(2);
  });

  it("blocks reading private keys", () => {
    expect(bash("cat github-app.private-key.pem").status).toBe(2);
    expect(bash("openssl rsa -in keys/app.pem -noout").status).toBe(2);
    expect(
      run({ tool_name: "Read", tool_input: { file_path: "/repo/github-app.pem" } }).status,
    ).toBe(2);
  });

  it("allows .env.example", () => {
    expect(run({ tool_name: "Read", tool_input: { file_path: "/repo/.env.example" } }).status).toBe(
      0,
    );
  });
});
