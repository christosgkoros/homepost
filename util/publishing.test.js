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

describe("content folder choice", () => {
  it("takes the picked folder, or the typed one for another folder or no radio", () => {
    expect(p.chosenContentDir({ content_dir: "content/posts", content_dir_other: "x" })).toBe(
      "content/posts",
    );
    expect(p.chosenContentDir({ content_dir: p.OTHER_DIR, content_dir_other: " a/b// " })).toBe(
      "a/b",
    );
    expect(p.chosenContentDir({ content_dir_other: "content/n" })).toBe("content/n");
    expect(p.chosenContentDir({ content_dir: ["a", "b"] })).toBe("");
    expect(p.chosenContentDir(undefined)).toBe("");
  });

  it("suggests the saved folder, else content/notes only when listed or nothing is", () => {
    expect(p.suggestedContentDir(["content/blog"], "content/x")).toBe("content/x");
    expect(p.suggestedContentDir(["content/blog", "content/notes"], null)).toBe("content/notes");
    expect(p.suggestedContentDir([], null)).toBe("content/notes");
    expect(p.suggestedContentDir(["content/blog"], null)).toBe("");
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

describe("settings validation", () => {
  it("accepts relative content folders only", () => {
    for (const ok of ["content/notes", "posts", "content/my_notes-2", "a.b/c"]) {
      expect(p.contentDirError(ok)).toBeNull();
    }
    for (const bad of ["", "/content", "../x", "a/./b", "a/..", "a//b", "a b", "a\\b"]) {
      expect(p.contentDirError(bad)).toEqual(expect.any(String));
    }
  });

  it("accepts empty or https templates with known placeholders", () => {
    expect(p.urlTemplateError("")).toBeNull();
    expect(p.urlTemplateError("https://b.example/{yyyy}/{mm}/{dd}/{slug}/")).toBeNull();
    expect(p.urlTemplateError("https://{slug}.b.example/")).toBeNull();
    expect(p.urlTemplateError("http://b.example/{slug}")).toMatch(/https/);
    expect(p.urlTemplateError("javascript:alert(1)")).toMatch(/https/);
    expect(p.urlTemplateError("https://u:p@b.example/")).toMatch(/https/);
    expect(p.urlTemplateError("https://b.example/{}")).toMatch(/Unknown placeholder \{\}/);
    expect(p.urlTemplateError("/notes/{slug}")).toMatch(/full URL/);
    expect(p.urlTemplateError(`https://b.example/${"a".repeat(500)}`)).toMatch(/too long/);
  });

  it("accepts empty or valid branch names", () => {
    for (const ok of ["", "main", "feature/notes", "v1.2", "release-2026_01"]) {
      expect(p.branchError(ok)).toBeNull();
    }
    for (const bad of ["a..b", "-x", "a b", "x.lock", "a/.b", "a//b", "/a", "a/", "a.", "a~1"]) {
      expect(p.branchError(bad)).toEqual(expect.any(String));
    }
  });

  it("trims the form, drops trailing slashes and reads the checkbox", () => {
    const { values, errors } = p.parseSettingsForm({
      content_dir: " content/notes/ ",
      front_matter: "toml",
      url_template: " ",
      branch: " main ",
      draft: "on",
    });
    expect(errors).toEqual([]);
    expect(values).toEqual({
      contentDir: "content/notes",
      frontMatter: "toml",
      urlTemplate: "",
      branch: "main",
      draft: true,
    });
    expect(p.parseSettingsForm({ content_dir: ["x"] }).errors).toHaveLength(2);
  });
});
