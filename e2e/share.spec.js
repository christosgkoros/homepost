const { test, expect, expectAccessible } = require("./fixtures");

// A complete 1x1 PNG, as base64
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// What Android's share sheet sends to the manifest's share target: a multipart POST to /share
async function sharePhoto(page, { text, name }) {
  await page.evaluate(
    ({ text, name, png }) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const form = document.createElement("form");
      form.method = "POST";
      form.action = "/share";
      form.enctype = "multipart/form-data";
      const textInput = document.createElement("input");
      textInput.name = "text";
      textInput.value = text;
      const files = document.createElement("input");
      files.type = "file";
      files.name = "files";
      const list = new DataTransfer();
      list.items.add(new File([bytes], name, { type: "image/png" }));
      files.files = list.files;
      form.append(textInput, files);
      document.body.append(form);
      form.submit();
    },
    { text, name, png: PNG },
  );
}

test("a photo shared to Homepost lands in a slot, once", async ({ page }) => {
  await page.goto("/__e2e/sign-in");
  await expect(page.getByRole("heading", { name: "Write" })).toBeVisible();
  // The composer registers the service worker; wait until it is active
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

  await sharePhoto(page, { text: "From the gallery", name: "shared.png" });
  await page.waitForURL(/\/share\?text=From\+the\+gallery$/);

  const rows = page.locator("[data-photo].is-filled");
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator("[data-photo-name]")).toHaveText("shared.png");
  await expect(page.locator("#note")).toHaveValue(/From the gallery/);
  await expect(page.locator("#note")).toHaveValue(/!\[\]\(photo:1\)/);
  await expect(rows.first().locator("[data-alt-warning]")).toBeVisible();
  await expectAccessible(page);

  // The composer took it out of storage: reloading doesn't add it again
  await expect
    .poll(() => page.evaluate(() => caches.open("homepost-shared-photos").then((c) => c.keys())))
    .toHaveLength(0);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Write" })).toBeVisible();
  await expect(page.locator("[data-photo].is-filled")).toHaveCount(0);
});

test("signed out, a shared photo waits through sign-in", async ({ page }) => {
  // Installed earlier, when the composer was last open
  await page.goto("/privacy");
  await page.evaluate(() =>
    navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready),
  );

  await sharePhoto(page, { text: "", name: "later.png" });
  await page.waitForURL(/\/login$/);
  await page.goto("/__e2e/sign-in");
  await expect(page.getByRole("heading", { name: "Write" })).toBeVisible();
  const rows = page.locator("[data-photo].is-filled");
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator("[data-photo-name]")).toHaveText("later.png");
});

test("the service worker deletes shared photos older than an hour", async ({ page }) => {
  await page.goto("/privacy");
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    const cache = await caches.open("homepost-shared-photos");
    const headers = { "Content-Type": "image/png", "X-File-Name": "old.png" };
    const old = String(Date.now() - 61 * 60 * 1000);
    await cache.put(
      "/__shared-photo/old",
      new Response("x", { headers: { ...headers, "X-Shared-At": old } }),
    );
    await cache.put(
      "/__shared-photo/new",
      new Response("x", { headers: { ...headers, "X-Shared-At": String(Date.now()) } }),
    );
  });
  await page.goto("/terms"); //a navigation wakes the worker
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await (await caches.open("homepost-shared-photos")).keys()).map(
          (k) => new URL(k.url).pathname,
        ),
      ),
    )
    .toEqual(["/__shared-photo/new"]);
});

test.describe("without the service worker", () => {
  // As before the worker is installed: the share POST reaches the server
  test.use({ serviceWorkers: "block" });

  test("a share POST asks to share again", async ({ page }) => {
    await page.goto("/__e2e/sign-in");
    await expect(page.getByRole("heading", { name: "Write" })).toBeVisible();
    await sharePhoto(page, { text: "Hello", name: "lost.png" });
    await page.waitForURL(/\/\?share=reopen$/);
    await expect(page.getByText("share it again")).toBeVisible();
    await expect(page.locator("[data-photo].is-filled")).toHaveCount(0);
  });
});
