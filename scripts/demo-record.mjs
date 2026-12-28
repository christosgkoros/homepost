// Records the landing page's demo video: Playwright's Chromium, phone-sized at 2× pixel density,
// writes the hero's sample note in the composer of e2e/server.js (the browser tests' fakes:
// signed in as Mona, a private repo, Mastodon and Bluesky connected, nothing leaves the machine)
// and publishes it. Every frame is a screenshot, taken when the script says so (see
// demo-timeline.mjs), so the timing comes from frame counts, not the clock, and the same code
// gives the same video. ffmpeg (from the PATH, not an npm dependency) then makes the MP4, WebM,
// poster and README GIF, and the review frames. Run `npm run demo:record` after visible changes
// to the composer or success page and commit the files it writes. See docs/development.md
// ("Demo video"). CI never runs it.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FPS, scrollFrames, seconds, tapIndicator, typingFrames } from "./demo-timeline.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = (file) => path.join(root, file);
const MB = 1024 * 1024;
const OUTPUTS = {
  mp4: { file: out("public/videos/demo.mp4"), maxBytes: 3 * MB },
  webm: { file: out("public/videos/demo.webm"), maxBytes: 3 * MB },
  poster: { file: out("public/videos/demo-poster.jpg"), maxBytes: 250 * 1024 },
  gif: { file: out("docs/images/demo.gif"), maxBytes: 3 * MB },
};
// Frames every two seconds, to look at before committing (gitignored)
const REVIEW = out("test-results/demo-review");
const VIEWPORT = { width: 390, height: 844 };
const NOTE = "Finally fixed the squeaky gate. Two screws and a bit of oil.";
const TAGS = "home diy";

// Before anything is recorded: without ffmpeg there would be only a folder of screenshots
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
  env: { ...process.env, PORT: String(port), E2E_PRIVATE_REPO: "1" },
  stdio: ["ignore", "ignore", "inherit"],
});
const work = mkdtempSync(path.join(tmpdir(), "homepost-demo-"));
const frameFile = (i) => path.join(work, `frame-${String(i).padStart(5, "0")}.png`);

try {
  await waitForServer(`${baseURL}/privacy`, server);
  const browser = await chromium.launch();
  let count = 0;
  let posterFrame = 0;
  /** @type {number[]} each tap's frame with the indicator fully shown, for the review */
  const tapFrames = [];
  try {
    const context = await browser.newContext({
      baseURL,
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: "light",
      // The page's own transitions would run on the clock; the script moves everything itself
      reducedMotion: "reduce",
      // Lets the script add the tap indicator's styles
      bypassCSP: true,
    });
    // Signed in before the page opens, so the video starts on the composer
    await context.request.get("/__e2e/sign-in");
    const page = await context.newPage();

    // Screenshots honour deviceScaleFactor (recordVideo wouldn't): 780×1688 frames
    const shoot = () => page.screenshot({ type: "png", animations: "disabled", caret: "hide" });
    const emit = (png, frames = 1) => {
      for (let i = 0; i < frames; i++) writeFileSync(frameFile(count++), png);
    };
    const frame = async () => emit(await shoot());
    /** The page as it is now, for this many frames */
    const hold = async (frames) => emit(await shoot(), frames);

    const scrollY = () => page.evaluate(() => globalThis.scrollY);
    /** Eases the page so the element sits at `at` (0 top, 1 bottom) of the screen */
    async function scrollTo(locator, at, frames) {
      const to = await locator.evaluate((el, at) => {
        const { document, innerHeight, scrollY } = globalThis;
        const box = el.getBoundingClientRect();
        const y = scrollY + box.top + box.height / 2 - innerHeight * at;
        const max = document.documentElement.scrollHeight - innerHeight;
        return Math.round(Math.min(Math.max(0, y), max));
      }, at);
      for (const y of scrollFrames(await scrollY(), to, frames)) {
        await page.evaluate((y) => globalThis.scrollTo({ top: y, behavior: "instant" }), y);
        await frame();
      }
    }

    /** Shows a soft circle where the control is tapped; taps it when the circle is fully shown */
    async function tap(locator, { navigates = false } = {}) {
      const box = await locator.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const { frames, tapFrame } = tapIndicator();
      for (const [i, { opacity, scale }] of frames.entries()) {
        await page.evaluate(
          ({ x, y, opacity, scale }) => {
            const { document } = globalThis;
            let dot = document.getElementById("demo-tap");
            if (!dot) {
              dot = document.createElement("div");
              dot.id = "demo-tap";
              Object.assign(dot.style, {
                position: "fixed",
                width: "44px",
                height: "44px",
                margin: "-22px 0 0 -22px",
                borderRadius: "50%",
                // Mid-grey with a light ring, so it shows on light fields and the dark Publish
                background: "rgb(128, 128, 136)",
                boxShadow: "0 0 0 3px rgba(255, 255, 255, 0.85)",
                pointerEvents: "none",
                zIndex: "2147483647",
              });
              document.body.append(dot);
            }
            Object.assign(dot.style, {
              left: `${x}px`,
              top: `${y}px`,
              opacity: String(opacity),
              transform: `scale(${scale})`,
            });
          },
          { x, y, opacity, scale },
        );
        if (i === tapFrame && !navigates) await locator.tap();
        if (i === tapFrame) tapFrames.push(count);
        await frame();
      }
      // A tap that opens another page goes last, so the circle has faded on this one
      if (navigates) await locator.tap();
    }

    await page.goto("/");
    await page.getByRole("heading", { name: "Write" }).waitFor();
    await page.evaluate(() => globalThis.document.fonts.ready);
    await hold(seconds(1.5));

    const note = page.locator("#note");
    await tap(note);
    await hold(seconds(0.2));
    for (const chunk of typingFrames(NOTE, { seed: 3 })) {
      if (chunk) await page.keyboard.insertText(chunk);
      await frame();
    }
    posterFrame = count;
    await hold(seconds(1.5));

    // The tags under the note, keeping the note in view
    const tags = page.locator("#tags");
    await scrollTo(tags, 0.6, seconds(0.8));
    await hold(seconds(0.2));
    await tap(tags);
    for (const chunk of typingFrames(TAGS, { seed: 5, max: 2 })) {
      if (chunk) await page.keyboard.insertText(chunk);
      await frame();
    }
    await hold(seconds(1));

    const publish = page.locator("[data-publish]");
    await scrollTo(publish, 0.6, seconds(0.8));
    await hold(seconds(0.4));
    await tap(publish, { navigates: true });
    await page.getByRole("heading", { name: "Published" }).waitFor();
    await page.evaluate(() => globalThis.document.fonts.ready);
    // Long enough to read where the note went and that it was shared
    await hold(seconds(6.5));

    await context.close();
  } finally {
    await browser.close();
  }

  const duration = count / FPS;
  console.log(`Rendered ${count} frames, ${duration.toFixed(1)} s`);
  if (duration < 15 || duration > 25) {
    throw new Error(`The demo should take 15 to 25 seconds, not ${duration.toFixed(1)}`);
  }

  for (const { file } of Object.values(OUTPUTS)) mkdirSync(path.dirname(file), { recursive: true });
  const frames = ["-framerate", String(FPS), "-i", path.join(work, "frame-%05d.png")];
  // H.264 for Safari and everything else; +faststart so it plays before it has all downloaded
  ffmpeg([
    ...frames,
    ...["-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p"],
    ...["-r", String(FPS), "-movflags", "+faststart", OUTPUTS.mp4.file],
  ]);
  ffmpeg([
    ...frames,
    ...["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "30", "-row-mt", "1", "-pix_fmt", "yuv420p"],
    ...["-r", String(FPS), OUTPUTS.webm.file],
  ]);
  // The 2× frame with the note typed in
  ffmpeg(["-i", frameFile(posterFrame), "-frames:v", "1", "-q:v", "3", OUTPUTS.poster.file]);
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
  // A frame every two seconds from the MP4, to check for blur, clipping and overlaps
  rmSync(REVIEW, { recursive: true, force: true });
  mkdirSync(REVIEW, { recursive: true });
  ffmpeg(["-i", OUTPUTS.mp4.file, "-vf", "fps=1/2", path.join(REVIEW, "at-%02d.png")]);
  // And each tap, where the indicator is fully shown
  for (const [i, n] of tapFrames.entries()) {
    copyFileSync(frameFile(n), path.join(REVIEW, `tap-${i + 1}.png`));
  }
  console.log(`Review frames in ${path.relative(root, REVIEW)}/`);

  let tooBig = false;
  for (const { file, maxBytes } of Object.values(OUTPUTS)) {
    const { size } = statSync(file);
    const over = size > maxBytes;
    tooBig ||= over;
    console.log(
      `Wrote ${path.relative(root, file)} (${(size / 1024).toFixed(0)} KB)${over ? `, over ${(maxBytes / 1024).toFixed(0)} KB` : ""}`,
    );
  }
  if (tooBig) throw new Error("A file is over its size budget: shorten the holds, keep the CRF");
} finally {
  server.kill();
  rmSync(work, { recursive: true, force: true });
}
