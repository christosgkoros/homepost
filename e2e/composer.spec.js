const { test, expect, expectAccessible } = require("./fixtures");

// A complete 1x1 PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const photo = (name) => ({ name, mimeType: "image/png", buffer: PNG });

test("write, add and remove photos, then publish", async ({ page }) => {
  await page.goto("/__e2e/sign-in");
  await expect(page.getByRole("heading", { name: "Write" })).toBeVisible();
  await expectAccessible(page);

  const note = page.locator("#note");
  const rows = page.locator("[data-photo].is-filled");
  await note.fill("Hello from the browser");
  // The first photo's reference goes where the cursor is: after "Hello"
  await note.evaluate((el) => el.setSelectionRange(5, 5));

  await page.locator("[data-photo-picker]").setInputFiles(photo("one.png"));
  await expect(note).toHaveValue("Hello\n\n![](photo:1)\n\nfrom the browser");
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator("[data-photo-name]")).toHaveText("one.png");

  await page.getByLabel("Alt text for photo 1").fill("A dot");
  await expect(note).toHaveValue("Hello\n\n![A dot](photo:1)\n\nfrom the browser");

  await page.locator("[data-photo-picker]").setInputFiles(photo("two.png"));
  await expect(rows).toHaveCount(2);
  await expect(note).toHaveValue(/!\[\]\(photo:2\)/);

  await page.getByRole("button", { name: "Remove photo 2" }).click();
  await expect(rows).toHaveCount(1);
  await expect(note).not.toHaveValue(/photo:2/);

  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("heading", { name: "Published" })).toBeVisible();
  await expect(page.getByText("Committed to the blog repository with 1 photo")).toBeVisible();
  await expect(page.getByText("Posted to Mastodon")).toBeVisible();
  await expect(page.getByText("Posted to Bluesky")).toBeVisible();
});
