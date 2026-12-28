// Records the landing page's demo video: Playwright's Chromium, phone-sized, writes the hero's
// sample note in the composer of e2e/server.js (the browser tests' fakes: signed in as Mona,
// Mastodon and Bluesky connected, nothing leaves the machine) and publishes it. ffmpeg (from the
// PATH, not an npm dependency) then makes the MP4, WebM, poster and README GIF. Run
// `npm run demo:record` after visible changes to the composer or success page and commit the
// files it writes. See docs/development.md ("Demo video"). CI never runs it.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = (file) => path.join(root, file);
const OUTPUTS = {
  mp4: { file: out("public/videos/demo.mp4"), maxBytes: 1.5 * 1024 * 1024 },
  webm: { file: out("public/videos/demo.webm"), maxBytes: 1.5 * 1024 * 1024 },
  poster: { file: out("public/videos/demo-poster.jpg"), maxBytes: 300 * 1024 },
  gif: { file: out("docs/images/demo.gif"), maxBytes: 3 * 1024 * 1024 },
};
const VIEWPORT = { width: 390, height: 844 };
const NOTE = "Finally fixed the squeaky gate. Two screws and a bit of oil.";
const TAGS = "home diy";

// Before anything is recorded: without ffmpeg there would be only a raw WebM
const probe = spawnSync("ffmpeg", ["-hide_banner", "-version"], { stdio: "ignore" });
if (probe.error || probe.status !== 0) {
  console.error(
    "ffmpeg isn't on your PATH, and the demo needs it to make the MP4, WebM, poster and GIF.\n" +
      "Install it (macOS: brew install ffmpeg; Debian or Ubuntu: sudo apt install ffmpeg;\n" +
      "Windows: winget install ffmpeg), check that `ffmpeg -version` works, then run this again.",
  );
  process.exit(1);
}

const { chromium } = await import("@playwright/test");

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForServer(url, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("e2e/server.js exited before it was ready");
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  throw new Error(`e2e/server.js didn't answer on ${url}`);
}

function ffmpeg(args) {
  const run = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    stdio: "inherit",
  });
  if (run.status !== 0) throw new Error(`ffmpeg ${args.join(" ")} failed`);
}

const port = await freePort();
const baseURL = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [out("e2e/server.js")], {
  env: { ...process.env, PORT: String(port) },
  stdio: ["ignore", "ignore", "inherit"],
});
const work = mkdtempSync(path.join(tmpdir(), "homepost-demo-"));

try {
  await waitForServer(`${baseURL}/privacy`, server);
  const browser = await chromium.launch();
  /** @type {{ start: number, poster: number, end: number }} seconds into the raw recording */
  const marks = { start: 0, poster: 0, end: 0 };
  let raw;
  try {
    const context = await browser.newContext({
      baseURL,
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      colorScheme: "light",
      reducedMotion: "no-preference",
      recordVideo: { dir: work, size: VIEWPORT },
    });
    // Signed in before the page opens, so the recording starts on the composer
    await context.request.get("/__e2e/sign-in");
    const page = await context.newPage();
    const opened = Date.now();
    const at = () => (Date.now() - opened) / 1000;

    await page.goto("/");
    await page.getByRole("heading", { name: "Write" }).waitFor();
    await page.evaluate(() => globalThis.document.fonts.ready);
    marks.start = at();
    await sleep(1500);

    const note = page.locator("#note");
    await note.tap();
    await sleep(400);
    await note.pressSequentially(NOTE, { delay: 65 });
    marks.poster = at();
    await sleep(1200);

    const tags = page.locator("#tags");
    await tags.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    await sleep(700);
    await tags.tap();
    await sleep(300);
    await tags.pressSequentially(TAGS, { delay: 140 });
    await sleep(1200);

    const publish = page.locator("[data-publish]");
    await publish.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    await sleep(1200);
    await publish.tap();
    await page.getByRole("heading", { name: "Published" }).waitFor();
    // Long enough to read where the note went and that it was shared
    await sleep(5500);
    marks.end = at();

    raw = await page.video().path();
    await context.close();
  } finally {
    await browser.close();
  }

  const duration = marks.end - marks.start;
  console.log(`Recorded ${duration.toFixed(1)} s`);
  if (duration < 15 || duration > 25) {
    throw new Error(`The demo should take 15 to 25 seconds, not ${duration.toFixed(1)}`);
  }

  for (const { file } of Object.values(OUTPUTS)) mkdirSync(path.dirname(file), { recursive: true });
  const trim = ["-ss", marks.start.toFixed(2), "-i", raw, "-t", duration.toFixed(2), "-an"];
  // H.264 for Safari and everything else; +faststart so it plays before it has all downloaded
  ffmpeg([
    ...trim,
    ...["-c:v", "libx264", "-preset", "slow", "-crf", "26", "-pix_fmt", "yuv420p"],
    ...["-movflags", "+faststart", OUTPUTS.mp4.file],
  ]);
  ffmpeg([
    ...trim,
    ...["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "38", "-row-mt", "1", "-pix_fmt", "yuv420p"],
    OUTPUTS.webm.file,
  ]);
  // A frame with the note typed in
  const posterAt = Math.max(0, marks.poster - marks.start + 0.3).toFixed(2);
  ffmpeg([
    "-ss",
    posterAt,
    "-i",
    OUTPUTS.mp4.file,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    OUTPUTS.poster.file,
  ]);
  // The README's GIF, 360 px wide, with one palette made for it (palettegen, then paletteuse)
  ffmpeg([
    "-i",
    OUTPUTS.mp4.file,
    "-vf",
    "fps=10,scale=360:-2:flags=lanczos,split[a][b];" +
      "[a]palettegen=max_colors=96:stats_mode=diff[p];" +
      "[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
    "-loop",
    "0",
    OUTPUTS.gif.file,
  ]);

  let tooBig = false;
  for (const { file, maxBytes } of Object.values(OUTPUTS)) {
    const { size } = statSync(file);
    const over = size > maxBytes;
    tooBig ||= over;
    console.log(
      `Wrote ${path.relative(root, file)} (${(size / 1024).toFixed(0)} KB)${over ? `, over ${(maxBytes / 1024).toFixed(0)} KB` : ""}`,
    );
  }
  if (tooBig) throw new Error("A file is over its size budget: raise the CRF or shorten the demo");
} finally {
  server.kill();
  rmSync(work, { recursive: true, force: true });
}
