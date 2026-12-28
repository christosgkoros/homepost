const { test, expect } = require("./fixtures");

// What the signed-in top bar looks like at this width: whether anything in it wraps (a text run
// on more than one line, or its items on different lines) or overflows, and the size of each
// link. The e2e user has no avatar, so one is added first, as a real GitHub user has.
async function measureTopbar(page) {
  return page.locator("header.topbar").evaluate((bar) => {
    const login = bar.querySelector(".account-email");
    if (!bar.querySelector(".avatar")) {
      const avatar = document.createElement("img");
      Object.assign(avatar, { className: "avatar", alt: "", width: 28, height: 28 });
      avatar.src = "/favicon-32x32.png";
      login.before(avatar);
    }
    // The lines an item's text is on (the mark's text is in its span, beside the picture)
    const lines = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el.querySelector("span") || el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    };
    const items = [bar.querySelector(".brand"), ...bar.querySelectorAll(".link-button")];
    const middles = items.map((el) => {
      const r = el.getBoundingClientRect();
      return Math.round(r.top + r.height / 2);
    });
    return {
      items: items.map((el) => ({
        text: el.textContent.trim(),
        lines: lines(el),
        overflows: el.scrollWidth > el.clientWidth,
        height: el.getBoundingClientRect().height,
        right: el.getBoundingClientRect().right,
      })),
      oneLine: Math.max(...middles) - Math.min(...middles) <= 1,
      barOverflows: bar.scrollWidth > bar.clientWidth,
      pageOverflows: document.documentElement.scrollWidth > window.innerWidth,
      loginShown: login.getClientRects().length > 0,
    };
  });
}

// Skipped by viewport, so no page is opened (the fixture would check an empty one)
test.describe("on a phone", () => {
  test.skip(({ viewport }) => viewport?.width !== 360, "the phone project");

  test("the signed-in top bar fits on one line", async ({ page }) => {
    await page.goto("/__e2e/sign-in");

    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 740 });
      const bar = await measureTopbar(page);
      expect(bar.items.map((i) => i.text)).toEqual(["Homepost", "Settings", "Account", "Sign out"]);
      for (const item of bar.items) {
        expect(item.lines, `${item.text} wraps at ${width}px`).toBe(1);
        expect(item.overflows, `${item.text} overflows at ${width}px`).toBe(false);
        expect(item.right, `${item.text} is off screen at ${width}px`).toBeLessThanOrEqual(width);
        if (item.text !== "Homepost") expect(item.height).toBeGreaterThanOrEqual(44);
      }
      expect(bar.oneLine, `items on more than one line at ${width}px`).toBe(true);
      expect(bar.barOverflows, `the bar overflows at ${width}px`).toBe(false);
      expect(bar.pageOverflows, `the page scrolls sideways at ${width}px`).toBe(false);
      // Rather than cut off mid-word, the login is left to /account
      expect(bar.loginShown, `the login is shown at ${width}px`).toBe(false);
    }
  });
});

test.describe("on a wide screen", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 600, "the desktop project");

  test("the signed-in top bar shows the login", async ({ page }) => {
    await page.goto("/__e2e/sign-in");
    await expect(page.locator("header.topbar .account-email")).toHaveText("mona");
    const bar = await measureTopbar(page);
    expect(bar.loginShown).toBe(true);
    expect(bar.oneLine).toBe(true);
    expect(bar.items.every((i) => i.lines === 1 && !i.overflows)).toBe(true);
  });
});

test("the top bar links show where the keyboard focus is", async ({ page }) => {
  await page.goto("/__e2e/sign-in");
  const settings = page.locator("header.topbar").getByRole("link", { name: "Settings" });
  await settings.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(settings).toBeFocused();
  const shadow = await settings.evaluate((el) => getComputedStyle(el).boxShadow);
  expect(shadow).not.toBe("none");
});
