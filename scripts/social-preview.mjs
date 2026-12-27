// Exports docs/images/social-preview.svg to public/images/social-preview.png (1280×640), the
// landing page's og:image, with Playwright's Chromium. Run `npm run social-preview` after
// changing the SVG and commit both. See docs/development.md ("Social preview image").
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const svg = fileURLToPath(new URL("../docs/images/social-preview.svg", import.meta.url));
const png = fileURLToPath(new URL("../public/images/social-preview.png", import.meta.url));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.goto(pathToFileURL(svg).href);
  await page.screenshot({ path: png });
  console.log(`Wrote ${png}`);
} finally {
  await browser.close();
}
