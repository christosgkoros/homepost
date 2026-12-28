const { test, expect, expectAccessible } = require("./fixtures");

// The fixtures fail on any console error, so a Content Security Policy block fails these too
test("the demo video plays on the landing page once it is in view", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const video = page.locator("video[data-demo]");
  await video.scrollIntoViewIfNeeded();
  await expect
    .poll(() => video.evaluate((el) => !el.paused && el.currentTime > 0.5), { timeout: 10_000 })
    .toBe(true);
  expect(await video.evaluate((el) => el.currentSrc)).toMatch(/\/videos\/demo\.mp4\?v=/);
  // Rendered at 2×, and never shown wider than its natural CSS size
  expect(await video.evaluate((el) => [el.videoWidth, el.videoHeight])).toEqual([1080, 1350]);
  expect((await video.boundingBox()).width).toBeLessThanOrEqual(540);
});

test("with reduced motion the demo video stays on its poster, with controls", async ({
  page,
}, testInfo) => {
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
  ).toEqual({ paused: true, plays: 0, controls: true });
  const poster = await video.getAttribute("poster");
  expect((await page.request.get(poster)).headers()["content-type"]).toBe("image/jpeg");
  await page.locator(".landing-demo").screenshot({ path: testInfo.outputPath("demo-poster.png") });
  await expectAccessible(page);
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
