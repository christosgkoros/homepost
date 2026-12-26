const base = require("@playwright/test");
const { test, expect, expectAccessible } = require("./fixtures");

// Pages no other spec visits, loaded under the app's Content-Security-Policy: the fixture fails
// the test on any violation or console error
test("the privacy page", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("the terms page", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByRole("heading", { level: 1, name: "Terms of use" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Terms", exact: true })).toBeVisible();
  await expectAccessible(page);
});

// Chromium logs the 404 status itself as a console error, which the fixture would fail on, so
// this test uses the plain page and fails on CSP violations and page errors only
base.test("the error page", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  await page.exposeFunction("__reportCspViolation", (text) => errors.push(`csp: ${text}`));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__reportCspViolation(`${e.violatedDirective} blocked ${e.blockedURI || "inline"}`);
    });
  });

  const res = await page.goto("/__e2e/no-such-page");
  expect(res?.status()).toBe(404);
  expect(res?.headers()["content-security-policy"]).toContain("default-src 'self'");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expectAccessible(page);
  expect(errors).toEqual([]);
});
