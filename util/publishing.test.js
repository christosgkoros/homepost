import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const p = require("./publishing");

const date = new Date(2026, 0, 5, 9, 3);

describe("publishingSettings", () => {
  it("fills in defaults, with the template from HUGO_HOST", () => {
    expect(p.publishingSettings(null, { hugo_host: "https://blog.example/" })).toEqual({
      contentDir: "content/notes",
      frontMatter: "toml",
      urlTemplate: "https://blog.example/notes/{yyyy}/{mm}/{dd}/{slug}/",
      branch: "",
      draft: false,
    });
    const nulls = { contentDir: null, frontMatter: null, urlTemplate: null, branch: null };
    expect(p.publishingSettings(nulls, { hugo_host: "https://b.example" }).urlTemplate).toBe(
      "https://b.example/notes/{yyyy}/{mm}/{dd}/{slug}/",
    );
    expect(p.publishingSettings({}, {}).urlTemplate).toBe("");
  });

  it("keeps saved values, including an empty template", () => {
    const row = {
      contentDir: "posts",
      frontMatter: "yaml",
      urlTemplate: "",
      branch: "live",
      draft: true,
    };
    expect(p.publishingSettings(row, { hugo_host: "https://x.example" })).toEqual(row);
  });

  it("falls back to TOML for an unknown format", () => {
    expect(p.publishingSettings({ frontMatter: "json" }, {}).frontMatter).toBe("toml");
  });
});

describe("notePath", () => {
  it("builds the path under the content folder", () => {
    expect(p.notePath("content/notes", date, "Don't panic: v1.0!")).toBe(
      "content/notes/2026/01/05/dont-panic-v1-0.md",
    );
    expect(p.notePath("blog/posts", date, "Hi")).toBe("blog/posts/2026/01/05/hi.md");
  });
});

describe("postUrl", () => {
  it("fills the default template like the old HUGO_HOST link", () => {
    const template = p.defaultUrlTemplate("https://blog.example");
    expect(p.postUrl(template, date, "Hello world")).toBe(
      "https://blog.example/notes/2026/01/05/hello-world/",
    );
  });

  it("fills custom templates", () => {
    expect(p.postUrl("https://b.example/{yyyy}/{mm}/{dd}/{slug}/", date, "Hello world")).toBe(
      "https://b.example/2026/01/05/hello-world/",
    );
    expect(p.postUrl("https://b.example/posts/{slug}.html?d={dd}", date, "Hi")).toBe(
      "https://b.example/posts/hi.html?d=05",
    );
    expect(p.postUrl("https://b.example/{title}/{slug}", date, "Hi")).toBe("https://b.example//hi");
  });

  it("returns no link without a template", () => {
    expect(p.postUrl("", date, "Hi")).toBe("");
  });
});
