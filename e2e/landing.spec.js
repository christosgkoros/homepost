const { test, expect, expectAccessible } = require("./fixtures");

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
