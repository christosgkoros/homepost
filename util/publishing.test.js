import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const p = require("./publishing");

const date = new Date(2026, 0, 5, 9, 3);

describe("publishingSettings", () => {
  it("fills in defaults, with the template from HUGO_HOST", () => {
    expect(p.publishingSettings(null, { hugo_host: "https://blog.example/" })).toEqual({
      contentDir: "content",
      pathTemplate: "{yyyy}/{mm}/{dd}/{slug}.md",
      frontMatter: "toml",
      urlTemplate: "https://blog.example/notes/{yyyy}/{mm}/{dd}/{slug}/",
      branch: "",
      draft: false,
    });
    const nulls = {
      contentDir: null,
      pathTemplate: null,
      frontMatter: null,
      urlTemplate: null,
      branch: null,
    };
    expect(p.publishingSettings(nulls, { hugo_host: "https://b.example" })).toMatchObject({
      urlTemplate: "https://b.example/notes/{yyyy}/{mm}/{dd}/{slug}/",
      pathTemplate: p.DEFAULT_PATH_TEMPLATE,
    });
    expect(p.publishingSettings({}, {}).urlTemplate).toBe("");
  });

  it("keeps saved values, including an empty template", () => {
    const row = {
      contentDir: "posts",
      pathTemplate: "{slug}.md",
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

describe("content folder field", () => {
  it("takes the typed folder, trimmed, without trailing slashes", () => {
    expect(p.chosenContentDir({ content_dir: " content/posts/ " })).toBe("content/posts");
    expect(p.chosenContentDir({ content_dir: "content" })).toBe("content");
    expect(p.chosenContentDir({ content_dir: ["a", "b"] })).toBe("");
    expect(p.chosenContentDir(undefined)).toBe("");
  });

  it("suggests the saved folder, else Hugo's content root", () => {
    expect(p.suggestedContentDir("content/x")).toBe("content/x");
    expect(p.suggestedContentDir(null)).toBe("content");
    expect(p.suggestedContentDir("")).toBe("content");
  });

  it("drops trailing slashes quickly, even many of them", () => {
    const start = performance.now();
    expect(p.chosenContentDir({ content_dir: `a${"/".repeat(100000)}x/` })).toBe(
      `a${"/".repeat(100000)}x`,
    );
    expect(p.chosenContentDir({ content_dir: "/".repeat(100000) })).toBe("");
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("notePath", () => {
  it("uses the date layout for a NULL or empty template", () => {
    expect(p.notePath("content/notes", null, date, "Don't panic: v1.0!")).toBe(
      "content/notes/2026/01/05/dont-panic-v1-0.md",
    );
    expect(p.notePath("blog/posts", undefined, date, "Hi")).toBe("blog/posts/2026/01/05/hi.md");
    expect(p.notePath("blog/posts", "", date, "Hi")).toBe("blog/posts/2026/01/05/hi.md");
  });

  it.each([
    ["{yyyy}/{mm}/{dd}/{slug}.md", "content/notes/2026/01/05/hello-world.md"],
    ["{slug}.md", "content/notes/hello-world.md"],
    ["{slug}/index.md", "content/notes/hello-world/index.md"],
    ["{yyyy}-{mm}-{dd}-{slug}.md", "content/notes/2026-01-05-hello-world.md"],
  ])("fills the preset %s", (template, expected) => {
    expect(p.PATH_PRESETS.map((preset) => preset.template)).toContain(template);
    expect(p.notePath("content/notes", template, date, "Hello world")).toBe(expected);
  });

  it("fills a custom template", () => {
    expect(p.notePath("posts", "{yyyy}/notes-{mm}.{dd}_{slug}.md", date, "Hi")).toBe(
      "posts/2026/notes-01.05_hi.md",
    );
  });

  it("gives the same path for the same title on the same day", () => {
    const later = new Date(2026, 0, 5, 22, 59);
    for (const { template } of p.PATH_PRESETS) {
      expect(p.notePath("c", template, later, "Hi")).toBe(p.notePath("c", template, date, "Hi"));
    }
  });

  it("names an untitled note from its first words and the time", () => {
    const at = new Date(2026, 0, 5, 14, 30, 5);
    expect(p.notePath("c", null, at, "", "Good morning, world")).toBe(
      "c/2026/01/05/good-morning-world-143005.md",
    );
    expect(p.notePath("c", "{slug}/index.md", at, "", "🌧️")).toBe("c/143005/index.md");
  });

  it("lists every preset with an example path", () => {
    expect(p.pathLayouts("blog", date).map((layout) => layout.example)).toEqual([
      "blog/2026/01/05/my-note.md",
      "blog/my-note.md",
      "blog/my-note/index.md",
      "blog/2026-01-05-my-note.md",
    ]);
    expect(p.PATH_PRESETS[0].template).toBe(p.DEFAULT_PATH_TEMPLATE);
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

  it("uses an untitled note's slug, the same one as its file", () => {
    const at = new Date(2026, 0, 5, 14, 30, 5);
    const template = p.defaultUrlTemplate("https://blog.example");
    expect(p.postUrl(template, at, "", "Good morning, world")).toBe(
      "https://blog.example/notes/2026/01/05/good-morning-world-143005/",
    );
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

  it("accepts the presets and valid custom file layouts", () => {
    for (const { template } of p.PATH_PRESETS) expect(p.pathTemplateError(template)).toBeNull();
    for (const ok of ["notes/{slug}.md", "{yyyy}/{mm}/{slug}/index.md", "a_b-c.{slug}.md"]) {
      expect(p.pathTemplateError(ok)).toBeNull();
    }
  });

  it.each([
    ["", /Enter a file layout/],
    [`${"a".repeat(200)}{slug}.md`, /too long/],
    ["{year}/{slug}.md", /Unknown placeholder \{year\}/],
    ["{}{slug}.md", /Unknown placeholder \{\}/],
    ["{yyyy}/{mm}/note.md", /must include \{slug\}/],
    ["{slug}.html", /must end in \.md/],
    ["{slug}", /must end in \.md/],
    ["/{slug}.md", /no leading \//],
    ["../{slug}.md", /\. or \.\. segments/],
    ["./{slug}.md", /\. or \.\. segments/],
    ["a/../{slug}.md", /\. or \.\. segments/],
    ["a//{slug}.md", /empty segments/],
    ["a b/{slug}.md", /letters, digits/],
    ["a\\{slug}.md", /letters, digits/],
    ["{yyyy/{slug}.md", /letters, digits/],
    ["%2e%2e/{slug}.md", /letters, digits/],
  ])("rejects the file layout %j", (template, message) => {
    expect(p.pathTemplateError(template)).toMatch(message);
  });

  it("reads the file layout from the preset or the custom field", () => {
    const base = { content_dir: "c", front_matter: "toml" };
    const parse = (fields) => p.parseSettingsForm({ ...base, ...fields });
    expect(parse({ path_preset: "{slug}.md", path_template: "x" }).values.pathTemplate).toBe(
      "{slug}.md",
    );
    expect(parse({ path_preset: "custom", path_template: " a/{slug}.md " }).values).toMatchObject({
      pathTemplate: "a/{slug}.md",
    });
    expect(parse({ path_preset: "custom", path_template: "x.md" }).errors).toEqual([
      "The file layout must include {slug}.",
    ]);
    expect(parse({ path_preset: "{title}.md" }).errors).toEqual(["Choose a file layout."]);
    expect(parse({}).errors).toEqual(["Choose a file layout."]);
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
      path_preset: "{slug}/index.md",
      front_matter: "toml",
      url_template: " ",
      branch: " main ",
      draft: "on",
    });
    expect(errors).toEqual([]);
    expect(values).toEqual({
      contentDir: "content/notes",
      pathTemplate: "{slug}/index.md",
      frontMatter: "toml",
      urlTemplate: "",
      branch: "main",
      draft: true,
    });
    expect(p.parseSettingsForm({ content_dir: ["x"] }).errors).toHaveLength(3);
  });
});
