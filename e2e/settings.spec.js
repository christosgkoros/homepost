const { test, expect, expectAccessible } = require("./fixtures");

test("saving the settings says so", async ({ page }) => {
  await page.goto("/__e2e/sign-in?next=/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expectAccessible(page);

  await page.locator("#branch").fill("live");
  await page.getByRole("button", { name: "Save settings" }).click();

  await expect(page).toHaveURL(/\/settings\?saved$/);
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
  await expect(page.locator("#branch")).toHaveValue("live");
});

test("checking against my posts lists the keys Homepost won't write", async ({ page }) => {
  await page.goto("/__e2e/sign-in?next=/settings");
  await page.getByRole("button", { name: "Check against my posts" }).click();

  const result = page.locator("#post-check").getByRole("status");
  await expect(result).toContainText("Checked 2 posts.");
  await expect(result).toContainText("slug: Add it as extra front matter");
  await expectAccessible(page);
});
