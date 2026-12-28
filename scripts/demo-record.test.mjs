import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("./demo-record.mjs", import.meta.url));

// The recording itself needs Chromium and ffmpeg, so CI never runs it; only this check
describe("demo-record", () => {
  it("stops before recording, saying how to install ffmpeg, when it isn't on the PATH", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "no-ffmpeg-"));
    const run = spawnSync(process.execPath, [script], {
      env: { ...process.env, PATH: empty },
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("ffmpeg isn't on your PATH");
    expect(run.stderr).toContain("brew install ffmpeg");
    expect(run.stderr).toContain("apt install ffmpeg");
    expect(run.stdout).not.toContain("Recorded");
  });
});
