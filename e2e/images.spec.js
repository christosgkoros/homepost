// The README hero and the social card are hand-written SVG: every label must fit inside the box
// it is drawn in, since nothing wraps or clips text in SVG. Opened as files, so no app server.
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");
const { test, expect } = require("@playwright/test");

const IMAGES = ["hero-light.svg", "hero-dark.svg", "social-preview.svg"];

for (const name of IMAGES) {
  test(`docs/images/${name} draws every label inside its box`, async ({ page }, testInfo) => {
    await page.goto(pathToFileURL(join(__dirname, "..", "docs", "images", name)).href);
    const outside = await page.evaluate(() => {
      const box = (el) => el.getBBox();
      const inside = (inner, outer) =>
        inner.x >= outer.x - 0.5 &&
        inner.y >= outer.y - 0.5 &&
        inner.x + inner.width <= outer.x + outer.width + 0.5 &&
        inner.y + inner.height <= outer.y + outer.height + 0.5;
      return [...document.querySelectorAll("text")].flatMap((text) => {
        const t = box(text);
        const centre = { x: t.x + t.width / 2, y: t.y + t.height / 2, width: 0, height: 0 };
        // The smallest rect, in the same drawing, that the label's centre is in
        const [rect] = [...text.ownerSVGElement.querySelectorAll(":scope > rect")]
          .map((r) => box(r))
          .filter((r) => inside(centre, r))
          .sort((a, b) => a.width * a.height - b.width * b.height);
        return rect && !inside(t, rect) ? [text.textContent] : [];
      });
    });
    expect(outside).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(name.replace(".svg", ".png")) });
  });
}
