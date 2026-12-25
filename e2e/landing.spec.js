const { test, expect, expectAccessible } = require("./fixtures");

for (const colorScheme of ["light", "dark"]) {
  test(`the landing page in the ${colorScheme} colour scheme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await expectAccessible(page);
  });
}
