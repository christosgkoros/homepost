// Every spec uses this test: it fails on a console error or an uncaught page error, and on a
// serious or critical axe violation. Call expectAccessible after each page loads; the page the
// test ends on is checked again.
const base = require("@playwright/test");
const { default: AxeBuilder } = require("@axe-core/playwright");

const { expect } = base;

async function expectAccessible(page) {
  await page.waitForLoadState("load");
  const { violations } = await new AxeBuilder({ page }).analyze();
  const blocking = violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  expect(blocking, `axe violations on ${page.url()}`).toEqual([]);
}

const test = base.test.extend({
  page: async ({ page }, use, testInfo) => {
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    // Any Content-Security-Policy violation fails the test, on every page it visits
    await page.exposeFunction("__reportCspViolation", (text) => errors.push(`csp: ${text}`));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        window.__reportCspViolation(`${e.violatedDirective} blocked ${e.blockedURI || "inline"}`);
      });
    });
    await use(page);
    // A test that already failed has said why, and a skipped one never loaded a page
    if (testInfo.status !== testInfo.expectedStatus || testInfo.status === "skipped") return;
    await expectAccessible(page);
    expect(errors, "browser errors").toEqual([]);
  },
});

module.exports = { test, expect, expectAccessible };
