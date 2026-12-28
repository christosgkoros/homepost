const path = require("node:path");
const { test, expect, expectAccessible } = require("./fixtures");

// Screenshots of the How it works section for the owner to look at (gitignored)
const REVIEW = path.join(__dirname, "..", "test-results", "demo-review");

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

const playing = (video) => video.evaluate((el) => !el.paused && el.currentTime > 0.5);

// These set their own viewport, so they run once, not in both projects
test.describe("the demo video in How it works", () => {
  test.beforeEach(() => {
    test.skip(test.info().project.name !== "desktop", "sets its own viewport");
  });

  // The fixtures fail on any console error, so a Content Security Policy block fails these too
  test("plays once in view, with a pause/play button instead of native controls", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    const video = page.locator("video[data-demo]");
    await video.scrollIntoViewIfNeeded();
    await expect.poll(() => playing(video), { timeout: 10_000 }).toBe(true);
    expect(await video.evaluate((el) => el.currentSrc)).toMatch(/\/videos\/demo\.mp4\?v=/);
    expect(await video.evaluate((el) => [el.videoWidth, el.videoHeight])).toEqual([1080, 1350]);
    expect(await video.evaluate((el) => [el.controls, el.muted, el.loop])).toEqual([
      false,
      true,
      true,
    ]);

    // The step on screen is highlighted: Write first, then Publish
    const write = page.locator(".landing-steps li", { hasText: "Write" }).first();
    const publish = page.locator(".landing-steps li", { hasText: "Publish" });
    await video.evaluate((el) => (el.currentTime = 1));
    await expect(write).toHaveClass(/is-current/);
    await expect(publish).not.toHaveClass(/is-current/);
    await video.evaluate((el) => (el.currentTime = 12));
    await expect(publish).toHaveClass(/is-current/);
    await expect(write).not.toHaveClass(/is-current/);

    const pause = page.getByRole("button", { name: "Pause demo" });
    await pause.focus();
    // A visible focus ring
    expect(await pause.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
    await pause.click();
    await expect.poll(() => video.evaluate((el) => el.paused)).toBe(true);
    await page.getByRole("button", { name: "Play demo" }).click();
    await expect.poll(() => video.evaluate((el) => !el.paused)).toBe(true);
    await expect(page.getByRole("button", { name: "Pause demo" })).toBeVisible();
  });

  test("with reduced motion it stays on its poster until the button starts it", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Counts play events (currentTime and played can't tell: loading the metadata moves them to
    // the first frame's timestamp)
    await page.addInitScript(() => {
      window.demoPlays = 0;
      document.addEventListener("play", () => window.demoPlays++, true);
    });
    await page.goto("/");
    const video = page.locator("video[data-demo]");
    await video.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    expect(
      await video.evaluate((el) => ({
        paused: el.paused,
        plays: window.demoPlays,
        controls: el.controls,
      })),
    ).toEqual({ paused: true, plays: 0, controls: false });
    const poster = await video.getAttribute("poster");
    expect((await page.request.get(poster)).headers()["content-type"]).toBe("image/jpeg");
    await page.getByRole("button", { name: "Play demo" }).click();
    await expect.poll(() => playing(video), { timeout: 10_000 }).toBe(true);
    await expectAccessible(page);
  });

  test("on a 1280px screen it sits beside the steps and fits an 800px window", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const heading = page.getByRole("heading", { name: "How it works" });
    await heading.evaluate((el) => el.scrollIntoView({ block: "start" }));
    const video = await page.locator("video[data-demo]").boundingBox();
    const steps = await page.locator(".landing-steps").boundingBox();
    const top = (await heading.boundingBox()).y;
    expect(video.width).toBeGreaterThanOrEqual(400);
    expect(video.width).toBeLessThanOrEqual(460);
    expect(video.height / video.width).toBeCloseTo(5 / 4, 1);
    // The heading and the whole video are on screen together
    expect(top).toBeGreaterThanOrEqual(-1); // scrolled to the top, give or take rounding
    expect(video.y + video.height).toBeLessThanOrEqual(DESKTOP.height);
    // The steps in the other column, beside it
    expect(steps.x).toBeGreaterThanOrEqual(video.x + video.width);
    expect(steps.y).toBeLessThan(video.y + video.height);
  });

  test("on a 390px phone it is the content width, then the steps", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const video = await page.locator("video[data-demo]").boundingBox();
    const steps = await page.locator(".landing-steps").boundingBox();
    expect(video.width).toBeCloseTo(PHONE.width - 32, 0);
    expect(video.width).toBeLessThanOrEqual(540);
    expect(video.height).toBeLessThanOrEqual(PHONE.height * 0.75);
    expect(video.x).toBeGreaterThanOrEqual(0);
    expect(video.x + video.width).toBeLessThanOrEqual(PHONE.width);
    expect(steps.y).toBeGreaterThan(video.y + video.height);
  });

  for (const colorScheme of ["light", "dark"]) {
    for (const [name, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
      test(`screenshot of How it works at ${viewport.width}px, ${colorScheme}`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.goto("/");
        const section = page.locator("#how-it-works");
        await section.scrollIntoViewIfNeeded();
        // On its poster, with the button, and with the Write step highlighted as it would be
        await page
          .locator("video[data-demo]")
          .evaluate(
            (el) =>
              new Promise((done) =>
                el.readyState >= 1 ? done() : el.addEventListener("loadedmetadata", done),
              ),
          );
        await page.locator("video[data-demo]").evaluate((el) => (el.currentTime = 1));
        await expect(page.locator(".landing-steps .is-current")).toHaveCount(1);
        await section.screenshot({
          path: path.join(REVIEW, `how-it-works-${name}-${viewport.width}-${colorScheme}.png`),
        });
      });
    }
  }
});

test("without JavaScript the demo shows its poster with native controls", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  const video = page.locator("video[data-demo]");
  expect(await video.getAttribute("controls")).not.toBeNull();
  await expect(page.locator("[data-demo-toggle]")).toBeHidden();
  await expect(page.locator(".landing-steps .is-current")).toHaveCount(0);
  await context.close();
});

for (const colorScheme of ["light", "dark"]) {
  test(`the landing page in the ${colorScheme} colour scheme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await expectAccessible(page);
  });

  test(`the hero picture fits, in the ${colorScheme} colour scheme`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.goto("/");
    const art = page.locator(".hero-art");
    await expect(art.locator(".hero-path")).toHaveText(
      "yourname/blog › content/2026/05/12/squeaky-gate-fixed.md",
    );
    await expect(art.locator(".hero-generators")).toHaveText("Hugo · Jekyll · Eleventy · Astro");
    await expect(art.locator(".hero-build")).toBeVisible();
    // No text is wider than its box (so none is clipped), and the picture fits the page
    const overflowing = await art.evaluate((root) =>
      [...root.querySelectorAll("div, p")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => `${el.className}: ${el.textContent.trim()}`),
    );
    expect(overflowing).toEqual([]);
    const box = await art.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    await art.screenshot({ path: testInfo.outputPath(`hero-${colorScheme}.png`) });
  });
}
