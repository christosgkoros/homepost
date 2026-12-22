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
});

describe("notePath and postUrl", () => {
  it("builds the path under the content folder", () => {
    expect(p.notePath("content/notes", date, "Don't panic: v1.0!")).toBe(
      "content/notes/2026/01/05/dont-panic-v1-0.md",
    );
    expect(p.notePath("blog/posts", date, "Hi")).toBe("blog/posts/2026/01/05/hi.md");
  });

  it("fills the URL template", () => {
    expect(p.postUrl("https://b.example/{yyyy}/{mm}/{dd}/{slug}/", date, "Hello world")).toBe(
      "https://b.example/2026/01/05/hello-world/",
    );
    expect(p.postUrl("https://b.example/posts/{slug}.html?d={dd}", date, "Hi")).toBe(
      "https://b.example/posts/hi.html?d=05",
    );
    expect(p.postUrl("", date, "Hi")).toBe("");
  });
});

describe("validation", () => {
  it("accepts relative content folders and rejects absolute paths, .. and odd characters", () => {
    for (const ok of ["content/notes", "posts", "content/my_notes.v2"]) {
      expect(p.contentDirError(ok), ok).toBeNull();
    }
    for (const bad of ["", "/content", "../x", "content/../../x", "a/./b", "a//b", "a\\b", "a b"]) {
      expect(p.contentDirError(bad), bad).not.toBeNull();
    }
  });

  it("accepts https URL templates and rejects others", () => {
    expect(p.urlTemplateError("")).toBeNull();
    expect(p.urlTemplateError("https://b.example/notes/{yyyy}/{mm}/{dd}/{slug}/")).toBeNull();
    for (const bad of [
      "http://b.example/{slug}",
      "javascript:alert(1)//{slug}",
      "/notes/{slug}",
      "https://user:pw@b.example/{slug}",
      "https://b.example/{title}",
    ]) {
      expect(p.urlTemplateError(bad), bad).not.toBeNull();
    }
  });

  it("accepts branch names and rejects bad ones", () => {
    for (const ok of ["", "main", "gh-pages", "release/2026"]) expect(p.branchError(ok)).toBeNull();
    for (const bad of ["-x", "a..b", "a b", "a/", ".hidden", "x.lock", "a~1"]) {
      expect(p.branchError(bad), bad).not.toBeNull();
    }
  });

  it("parses the form, trimming values and the folder's trailing slash", () => {
    const { values, errors } = p.parseSettingsForm({
      content_dir: " posts/ ",
      front_matter: "yaml",
      url_template: " https://b.example/{slug}/ ",
      branch: "",
      draft: "on",
    });
    expect(errors).toEqual([]);
    expect(values).toEqual({
      contentDir: "posts",
      frontMatter: "yaml",
      urlTemplate: "https://b.example/{slug}/",
      branch: "",
      draft: true,
    });
    expect(p.parseSettingsForm({ content_dir: "/x", front_matter: "json" }).errors).toHaveLength(2);
  });
});
