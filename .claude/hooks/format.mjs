#!/usr/bin/env node
// PostToolUse: format the file the agent just edited with Prettier.
// Never fails the tool call; formatting problems surface in `npm run check`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const file = input.tool_input?.file_path;
if (!file || !/\.(ts|tsx|js|jsx|mjs|cjs|mts|json|css|md|ya?ml)$/.test(file)) process.exit(0);

try {
  execFileSync("npx", ["--no-install", "prettier", "--write", "--ignore-unknown", file], {
    cwd: process.env.CLAUDE_PROJECT_DIR || process.cwd(),
    stdio: "ignore",
  });
} catch {
  // ignore: Prettier missing or file not parseable yet
}
process.exit(0);
