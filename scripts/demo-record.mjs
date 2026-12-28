// Records the landing page's demo video, a 4:5 story in five steps. First Playwright's Chromium,
// phone-sized at 2× pixel density, writes the hero's sample note in the composer of
// e2e/server.js (the browser tests' fakes: signed in as Mona, a private repo, Mastodon and
// Bluesky connected, nothing leaves the machine) and publishes it, one screenshot a frame. Then
// a stage page (demo-stage.pug, 540×675 at 2×) shows those screenshots in a phone frame, then the
// hero's Markdown file, the post on the site and the Mastodon and Bluesky cards, each with its
// caption. Every frame is taken when the script says so (see demo-timeline.mjs), so the timing
// comes from frame counts, not the clock, and the same code gives the same video. ffmpeg (from
// the PATH, not an npm dependency) then makes the MP4, WebM, poster, README storyboard and the
// review frames. Run `npm run demo:record` after visible changes to the composer, the success
// page or the hero, and commit the files it writes. See docs/development.md ("Demo video"). CI
// never runs it.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FPS,
  scrollFrames,
  seconds,
  storyFrames,
  tapIndicator,
  typingFrames,
} from "./demo-timeline.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = (file) => path.join(root, file);
const MB = 1024 * 1024;
const OUTPUTS = {
  mp4: { file: out("public/videos/demo.mp4"), maxBytes: 3 * MB },
  webm: { file: out("public/videos/demo.webm"), maxBytes: 3 * MB },
  poster: { file: out("public/videos/demo-poster.jpg"), maxBytes: 250 * 1024 },
  storyboard: { file: out("docs/images/demo-storyboard.jpg"), maxBytes: 600 * 1024 },
};
// Frames every two seconds, to look at before committing (gitignored)
const REVIEW = out("test-results/demo-review");
const VIEWPORT = { width: 390, height: 844 };
// The output frame: 1080×1350 (4:5), which also suits a Mastodon or Bluesky attachment
const STAGE = { width: 540, height: 675 };
const CAPTIONS = [
  "Write a note",
  "Publish",
  "It's a Markdown file in your repo",
  "Your site rebuilds as usual",
  "Shared with a link back",
];
// How long the steps after the composer last, and each crossfade
const FILE_FRAMES = seconds(3.6);
const SITE_FRAMES = seconds(3.2);
const POSTS_FRAMES = seconds(3.8);
const FADE = seconds(0.5);
const NOTE = "Finally fixed the squeaky gate. Two screws and a bit of oil.";
const TAGS = "home diy";

// Before anything is recorded: without ffmpeg there would be only a folder of screenshots
const probe = spawnSync("ffmpeg", ["-hide_banner", "-version"], { stdio: "ignore" });
if (probe.error || probe.status !== 0) {
  console.error(
    "ffmpeg isn't on your PATH, and the demo needs it to make the MP4, WebM, poster and storyboard.\n" +
      "Install it (macOS: brew install ffmpeg; Debian or Ubuntu: sudo apt install ffmpeg;\n" +
      "Windows: winget install ffmpeg), check that `ffmpeg -version` works, then run this again.",
  );
  process.exit(1);
}

const { chromium } = await import("@playwright/test");
const { default: pug } = await import("pug");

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
const numbered = (name, i) => path.join(work, `${name}-${String(i).padStart(5, "0")}.png`);
// The composer's own screenshots (780×1688), then the stage's: the video's frames (1080×1350)
const phoneFile = (i) => numbered("phone", i);
const frameFile = (i) => numbered("frame", i);

try {
  await waitForServer(`${baseURL}/privacy`, server);
  const browser = await chromium.launch();
  let count = 0;
  // The composer frame where "Publish" takes over from "Write a note"
  let publishAt = 0;
  /** @type {{ caption: string, from: number, to: number }[]} each step's time, for the review */
  const steps = [];
  /** @type {Record<string, number>} the frames the poster and storyboard are made from */
  const keyFrames = {};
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
      for (let i = 0; i < frames; i++) writeFileSync(phoneFile(count++), png);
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
    await hold(seconds(1));

    const note = page.locator("#note");
    await tap(note);
    await hold(seconds(0.2));
    for (const chunk of typingFrames(NOTE, { seed: 3 })) {
      if (chunk) await page.keyboard.insertText(chunk);
      await frame();
    }
    await hold(seconds(1));

    // The tags under the note, keeping the note in view
    const tags = page.locator("#tags");
    await scrollTo(tags, 0.6, seconds(0.8));
    await hold(seconds(0.2));
    await tap(tags);
    for (const chunk of typingFrames(TAGS, { seed: 5, max: 2 })) {
      if (chunk) await page.keyboard.insertText(chunk);
      await frame();
    }
    keyFrames.write = count;
    await hold(seconds(0.8));

    publishAt = count;
    const publish = page.locator("[data-publish]");
    await scrollTo(publish, 0.6, seconds(0.8));
    await hold(seconds(0.3));
    await tap(publish, { navigates: true });
    await page.getByRole("heading", { name: "Published" }).waitFor();
    await page.evaluate(() => globalThis.document.fonts.ready);
    // Long enough to see that it was committed and shared; the next steps show where it went
    await hold(seconds(2.4));

    await context.close();

    // The stage: the composer in a phone frame, then the hero's file, the site and the cards
    const scenes = [
      { layer: "phone", frames: publishAt },
      { layer: "phone", frames: count - publishAt },
      { layer: "file", frames: FILE_FRAMES },
      { layer: "site", frames: SITE_FRAMES },
      { layer: "posts", frames: POSTS_FRAMES },
    ];
    const story = storyFrames(scenes, FADE);
    let at = 0;
    for (const [i, { frames }] of scenes.entries()) {
      steps.push({ caption: CAPTIONS[i], from: at / FPS, to: (at + frames) / FPS });
      // Each later step's key frame is two thirds in, long after its fade
      if (i >= 2) keyFrames[scenes[i].layer] = at + Math.round((frames * 2) / 3);
      at += frames;
    }

    const stage = await browser.newContext({
      baseURL,
      viewport: STAGE,
      deviceScaleFactor: 2,
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    const html = pug.renderFile(path.join(root, "scripts/demo-stage.pug"), { captions: CAPTIONS });
    // The stage and the composer's screenshots are served from here; the stylesheet is the app's
    await stage.route("**/__demo/**", (route) => {
      const name = new URL(route.request().url()).pathname.split("/").pop();
      if (name === "stage") return route.fulfill({ contentType: "text/html", body: html });
      return route.fulfill({ contentType: "image/png", body: readFileSync(path.join(work, name)) });
    });
    const page2 = await stage.newPage();
    await page2.goto("/__demo/stage");
    await page2.evaluate(() => globalThis.document.fonts.ready);
    for (const [i, { scene, layers, captions }] of story.entries()) {
      // The composer's frames run under the first two steps; after them the phone shows the
      // Published page as it fades out, and the empty composer as it fades back in to loop
      const phone = i < count ? i : scene === scenes.length - 1 ? 0 : count - 1;
      const src = `/__demo/${path.basename(phoneFile(phone))}`;
      await page2.evaluate(
        async ({ layers, captions, src }) => {
          const { document } = globalThis;
          for (const el of document.querySelectorAll("[data-layer]")) {
            const o = String(layers[el.dataset.layer] ?? 0);
            el.style.opacity = o;
            el.style.setProperty("--o", o);
          }
          for (const el of document.querySelectorAll("[data-caption]")) {
            el.style.opacity = String(captions[el.dataset.caption] ?? 0);
          }
          const img = document.querySelector(".stage-phone img");
          if (img.getAttribute("src") !== src) {
            img.setAttribute("src", src);
            await img.decode();
          }
        },
        { layers, captions, src },
      );
      writeFileSync(frameFile(i), await page2.screenshot({ type: "png", animations: "disabled" }));
    }
    await stage.close();
  } finally {
    await browser.close();
  }

  const total = count + FILE_FRAMES + SITE_FRAMES + POSTS_FRAMES;
  const duration = total / FPS;
  console.log(`Rendered ${total} frames, ${duration.toFixed(1)} s`);
  if (duration < 20 || duration > 25) {
    throw new Error(`The demo should take 20 to 25 seconds, not ${duration.toFixed(1)}`);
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
  // The 2× frame with the Markdown file
  ffmpeg(["-i", frameFile(keyFrames.file), "-frames:v", "1", "-q:v", "3", OUTPUTS.poster.file]);
  // The README's storyboard: four key frames side by side, 1440 px wide, 8 px apart
  const board = ["write", "file", "site", "posts"];
  ffmpeg([
    ...board.flatMap((key) => ["-i", frameFile(keyFrames[key])]),
    "-filter_complex",
    board
      .map((_, i) => `[${i}]scale=354:-2:flags=lanczos,pad=362:ih:0:0:0xf6f4ef[f${i}]`)
      .join(";") +
      `;${board.map((_, i) => `[f${i}]`).join("")}hstack=inputs=${board.length},crop=1440:ih:0:0`,
    ...["-frames:v", "1", "-q:v", "3", OUTPUTS.storyboard.file],
  ]);
  // A frame every two seconds from the MP4, to check for blur, clipping and overlaps
  rmSync(REVIEW, { recursive: true, force: true });
  mkdirSync(REVIEW, { recursive: true });
  ffmpeg(["-i", OUTPUTS.mp4.file, "-vf", "fps=1/2", path.join(REVIEW, "at-%02d.png")]);
  // And each tap, where the indicator is fully shown
  for (const [i, n] of tapFrames.entries()) {
    copyFileSync(frameFile(n), path.join(REVIEW, `tap-${i + 1}.png`));
  }
  const timing = steps.map(
    ({ caption, from, to }, i) => `${i + 1}. ${caption}: ${from.toFixed(1)} to ${to.toFixed(1)} s`,
  );
  writeFileSync(path.join(REVIEW, "steps.txt"), `${timing.join("\n")}\n`);
  console.log(`${timing.join("\n")}\nReview frames in ${path.relative(root, REVIEW)}/`);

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
