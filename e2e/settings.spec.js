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

test("a public repo gets the drafts warning in the composer and on /settings", async ({ page }) => {
  const warning =
    "Your repository is public, so anyone can read drafts on GitHub, and they stay in its history.";
  await page.goto("/__e2e/sign-in");
  await expect(page.getByText("Save as draft")).toBeVisible();
  await expect(page.locator("[data-public-drafts]")).toHaveText(warning);

  await page.goto("/settings");
  await expect(page.getByText("Save new content as drafts by default")).toBeVisible();
  await expect(page.locator("[data-public-drafts]")).toHaveText(warning);
  await expectAccessible(page);
});

test("checking against my posts lists the keys Homepost won't write", async ({ page }) => {
  await page.goto("/__e2e/sign-in?next=/settings");
  await page.getByRole("button", { name: "Check against my posts" }).click();

  const result = page.locator("#post-check").getByRole("status");
  await expect(result).toContainText("Checked 2 posts.");
  await expect(result).toContainText("slug: Add it as extra front matter");
  // The keys are saved for publishing, with a way to clear them
  const saved = page.locator("[data-required-keys]");
  await expect(saved).toContainText(
    "Everything you publish must have these keys, which every checked post has:",
  );
  await expect(saved).toContainText("title, date, slug.");
  await expect(saved.getByRole("button", { name: "My site doesn't need these" })).toBeVisible();
  await expectAccessible(page);
});
