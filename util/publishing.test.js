import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const p = require("./publishing");

const date = new Date(2026, 0, 5, 9, 3);

describe("publishingSettings", () => {
  it("fills in defaults, with the template from HUGO_HOST", () => {
    expect(p.publishingSettings(null, { hugo_host: "https://blog.example/" })).toEqual({
      generator: "hugo",
      contentDir: "content",
      pathTemplate: "{yyyy}/{mm}/{dd}/{slug}.md",
      frontMatter: "toml",
      urlTemplate: "https://blog.example/notes/{yyyy}/{mm}/{dd}/{slug}/",
      branch: "",
      siteSkipsDrafts: false,
      draft: false,
      imageDir: "static/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      dateKey: "date",
      tagsKey: "tags",
      descriptionKey: null,
    });
    const nulls = {
      contentDir: null,
      pathTemplate: null,
      frontMatter: null,
      urlTemplate: null,
      branch: null,
      imageDir: null,
      imageUrl: null,
    };
    expect(p.publishingSettings(nulls, { hugo_host: "https://b.example" })).toMatchObject({
      urlTemplate: "https://b.example/notes/{yyyy}/{mm}/{dd}/{slug}/",
      pathTemplate: p.DEFAULT_PATH_TEMPLATE,
      imageDir: p.DEFAULT_IMAGE_DIR,
      imageUrl: p.DEFAULT_IMAGE_URL,
    });
    expect(p.publishingSettings({}, {}).urlTemplate).toBe("");
  });

  it("fills in Eleventy's defaults, and never a draft", () => {
    expect(p.publishingSettings({ generator: "eleventy", draft: true }, {})).toEqual({
      generator: "eleventy",
      contentDir: "content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      urlTemplate: "",
      branch: "",
      siteSkipsDrafts: false,
      draft: false,
      imageDir: "public/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      dateKey: "date",
      tagsKey: "tags",
      descriptionKey: null,
    });
  });

  it("keeps saved values, including an empty template", () => {
    const row = {
      generator: "hugo",
      contentDir: "posts",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      urlTemplate: "",
      branch: "live",
      siteSkipsDrafts: false,
      draft: true,
      imageDir: "assets/images",
      imageUrl: "/myrepo/assets/images",
      extraFrontMatter: [{ key: "layout", value: "post" }],
      dateKey: "pubDate",
      tagsKey: "none",
      descriptionKey: "summary",
    };
    expect(p.publishingSettings(row, { hugo_host: "https://x.example" })).toEqual(row);
  });

  it("keeps an offered description key and has none for anything else", () => {
    for (const descriptionKey of ["description", "summary", "excerpt"]) {
      expect(p.publishingSettings({ descriptionKey }, {}).descriptionKey).toBe(descriptionKey);
    }
    for (const bad of [null, undefined, "", "none", "Summary", "title", "x: 1"]) {
      expect(p.publishingSettings({ descriptionKey: bad }, {}).descriptionKey).toBeNull();
    }
  });

  it("has no extra front matter for NULL or anything but an array", () => {
    for (const extraFrontMatter of [null, undefined, {}, "layout: post"]) {
      expect(p.publishingSettings({ extraFrontMatter }, {}).extraFrontMatter).toEqual([]);
    }
  });

  it("keeps the offered date and tags keys and falls back to date and tags", () => {
    for (const dateKey of ["date", "pubDate", "publishDate", "pubDatetime"]) {
      expect(p.publishingSettings({ dateKey }, {}).dateKey).toBe(dateKey);
    }
    for (const tagsKey of ["tags", "categories", "keywords", "none"]) {
      expect(p.publishingSettings({ tagsKey }, {}).tagsKey).toBe(tagsKey);
    }
    for (const generator of ["hugo", "jekyll", "eleventy", "other"]) {
      for (const bad of [null, undefined, "", "Date", "created", "tags: x"]) {
        const row = { generator, dateKey: bad, tagsKey: bad };
        expect(p.publishingSettings(row, {})).toMatchObject({ dateKey: "date", tagsKey: "tags" });
      }
    }
  });

  it("falls back to TOML for an unknown format", () => {
    expect(p.publishingSettings({ frontMatter: "json" }, {}).frontMatter).toBe("toml");
  });

  it("treats a NULL or unknown generator as Hugo and keeps the known ones", () => {
    for (const generator of [null, undefined, "", "gatsby", "HUGO"]) {
      expect(p.publishingSettings({ generator }, {}).generator).toBe("hugo");
    }
    for (const generator of ["hugo", "jekyll", "other"]) {
      expect(p.publishingSettings({ generator }, {}).generator).toBe(generator);
    }
  });

  it("has drafts only on Hugo and Jekyll sites, whatever the saved draft setting", () => {
    expect(p.publishingSettings({ draft: true }, {}).draft).toBe(true);
    expect(p.publishingSettings({ generator: "hugo", draft: true }, {}).draft).toBe(true);
    expect(p.publishingSettings({ generator: "jekyll", draft: true }, {}).draft).toBe(true);
    expect(p.publishingSettings({ generator: "other", draft: true }, {}).draft).toBe(false);
    expect(p.supportsDrafts("hugo")).toBe(true);
    expect(p.supportsDrafts("jekyll")).toBe(true);
    expect(p.supportsDrafts("other")).toBe(false);
    expect(p.supportsDrafts("other", true)).toBe(false);
  });

  it("has drafts on an Eleventy site only when it leaves out draft: true pages", () => {
    const eleventy = (row) => p.publishingSettings({ generator: "eleventy", ...row }, {});
    expect(eleventy({ siteSkipsDrafts: true, draft: true })).toMatchObject({
      siteSkipsDrafts: true,
      draft: true,
    });
    expect(eleventy({ siteSkipsDrafts: false, draft: true })).toMatchObject({
      siteSkipsDrafts: false,
      draft: false,
    });
    expect(eleventy({ siteSkipsDrafts: null, draft: true }).draft).toBe(false);
    // The setting means nothing for the other generators
    expect(p.publishingSettings({ generator: "hugo", siteSkipsDrafts: true }, {})).toMatchObject({
      siteSkipsDrafts: false,
    });
    expect(p.supportsDrafts("eleventy", true)).toBe(true);
    expect(p.supportsDrafts("eleventy", false)).toBe(false);
    expect(p.supportsDrafts("hugo", false)).toBe(true);
  });
});

describe("generator defaults", () => {
  it("has Hugo's defaults for Hugo and Other, and Jekyll's conventions for Jekyll", () => {
    const hugo = {
      contentDir: "content",
      pathTemplate: "{yyyy}/{mm}/{dd}/{slug}.md",
      frontMatter: "toml",
      imageDir: "static/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      dateKey: "date",
      tagsKey: "tags",
    };
    expect(p.GENERATOR_DEFAULTS).toEqual({
      hugo,
      jekyll: {
        contentDir: "_posts",
        pathTemplate: "{yyyy}-{mm}-{dd}-{slug}.md",
        frontMatter: "yaml",
        imageDir: "assets/images",
        imageUrl: "/assets/images",
        extraFrontMatter: [{ key: "layout", value: "post" }],
        dateKey: "date",
        tagsKey: "tags",
      },
      eleventy: {
        contentDir: "content/blog",
        pathTemplate: "{slug}.md",
        frontMatter: "yaml",
        imageDir: "public/images",
        imageUrl: "/images",
        extraFrontMatter: [],
        dateKey: "date",
        tagsKey: "tags",
      },
      hexo: {
        contentDir: "source/_posts",
        pathTemplate: "{slug}.md",
        frontMatter: "yaml",
        imageDir: "source/images",
        imageUrl: "/images",
        extraFrontMatter: [],
        dateKey: "date",
        tagsKey: "tags",
      },
      zola: {
        contentDir: "content/blog",
        pathTemplate: "{slug}.md",
        frontMatter: "toml",
        imageDir: "static/images",
        imageUrl: "/images",
        extraFrontMatter: [],
        dateKey: "date",
        tagsKey: "tags",
      },
      astro: {
        contentDir: "src/content/blog",
        pathTemplate: "{slug}.md",
        frontMatter: "yaml",
        imageDir: "public/images",
        imageUrl: "/images",
        extraFrontMatter: [],
        dateKey: "pubDate",
        tagsKey: "tags",
        descriptionKey: "description",
      },
      other: hugo,
    });
    expect(p.defaultsFor("gatsby")).toBe(p.GENERATOR_DEFAULTS.hugo);
  });

  it("gives Astro YAML only, page bundles, no drafts, and its schema's image key", () => {
    expect(p.GENERATORS).toContainEqual({ value: "astro", label: "Astro" });
    expect(p.supportsDrafts("astro")).toBe(false);
    expect(p.offersToml("astro")).toBe(false);
    expect(p.offersPageBundle("astro")).toBe(true);
    const row = { generator: "astro", draft: true, imageKey: "heroImage" };
    expect(p.publishingSettings(row, {})).toMatchObject({
      generator: "astro",
      contentDir: "src/content/blog",
      frontMatter: "yaml",
      dateKey: "pubDate",
      draft: false,
      imageKey: "heroImage",
    });
    expect(p.publishingSettings({ ...row, imageKey: "title" }, {}).imageKey).toBeNull();
    const form = {
      generator: "astro",
      content_dir: "src/content/blog",
      path_preset: "{slug}/index.md",
      front_matter: "toml",
    };
    expect(p.parseSettingsForm(form, "astro").errors).toEqual([
      "Astro's content collections read YAML front matter, so choose YAML.",
    ]);
  });

  it("switches Hugo to Astro's defaults, description included, and back", () => {
    const form = {
      generator: "astro",
      content_dir: "content",
      path_preset: "{yyyy}/{mm}/{dd}/{slug}.md",
      front_matter: "toml",
      date_key: "date",
      tags_key: "tags",
      description_key: "none",
    };
    const { values, errors, changed } = p.parseSettingsForm(form, "hugo");
    expect(errors).toEqual([]);
    expect(values).toMatchObject({
      contentDir: "src/content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      imageDir: "public/images",
      dateKey: "pubDate",
      descriptionKey: "description",
    });
    expect(changed).toContain("descriptionKey");
    const back = { ...form, generator: "hugo", description_key: "description" };
    expect(p.parseSettingsForm(back, "astro").values.descriptionKey).toBeNull();
  });

  it("takes an Astro site's schema keys at setup, falling back to its defaults", () => {
    const base = { generator: "astro", content_dir: "src/content/blog" };
    expect(p.parseSetupForm(base).values).toMatchObject({ descriptionKey: "description" });
    const read = {
      ...base,
      schema_read: "on",
      date_key: "pubDatetime",
      tags_key: "keywords",
      description_key: "",
      image_key: "heroImage",
      url_template: "https://example.com/blog/{slug}/",
    };
    expect(p.parseSetupForm(read).values).toMatchObject({
      dateKey: "pubDatetime",
      tagsKey: "keywords",
      descriptionKey: null,
      imageKey: "heroImage",
      urlTemplate: "https://example.com/blog/{slug}/",
    });
    const crafted = { ...read, date_key: "updated", tags_key: "none", image_key: "draft" };
    const { values } = p.parseSetupForm(crafted);
    expect([values.dateKey, values.tagsKey, values.imageKey]).toEqual(["pubDate", "tags", null]);
  });

  it("gives Zola drafts, TOML and YAML, and every layout", () => {
    expect(p.GENERATORS).toContainEqual({ value: "zola", label: "Zola" });
    expect(p.supportsDrafts("zola")).toBe(true);
    expect(p.offersToml("zola")).toBe(true);
    expect(p.offersPageBundle("zola")).toBe(true);
    expect(p.publishingSettings({ generator: "zola", draft: true }, {})).toMatchObject({
      generator: "zola",
      contentDir: "content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "toml",
      draft: true,
    });
    const form = {
      generator: "zola",
      content_dir: "content/blog",
      path_preset: "{slug}.md",
      front_matter: "yaml",
    };
    expect(p.parseSettingsForm(form, "zola").errors).toEqual([]);
  });

  it("saves a Zola setup with its tags key: none when the config has no tags taxonomy", () => {
    const body = {
      generator: "zola",
      content_dir: "content/blog",
      url_template: "https://z.example/blog/{slug}/",
    };
    expect(p.parseSetupForm(body)).toEqual({
      values: {
        generator: "zola",
        contentDir: "content/blog",
        pathTemplate: "{slug}.md",
        frontMatter: "toml",
        imageDir: "static/images",
        imageUrl: "/images",
        extraFrontMatter: [],
        urlTemplate: "https://z.example/blog/{slug}/",
        siteSkipsDrafts: false,
        hexoDeploys: false,
        tagsKey: "tags",
      },
      errors: [],
    });
    expect(p.parseSetupForm({ ...body, zola_no_tags: "on" }).values.tagsKey).toBe("none");
    // Only Zola sets the tags key at setup, so the others keep the saved one
    const hugo = p.parseSetupForm({ ...body, generator: "hugo", zola_no_tags: "on" }).values;
    expect(hugo.tagsKey).toBeNull();
    expect(hugo.urlTemplate).toBeNull();
  });

  it("fills a Jekyll row's NULLs with Jekyll's defaults, but NULL extra front matter is none", () => {
    expect(p.publishingSettings({ generator: "jekyll" }, {})).toMatchObject({
      contentDir: "_posts",
      pathTemplate: "{yyyy}-{mm}-{dd}-{slug}.md",
      frontMatter: "yaml",
      imageDir: "assets/images",
      imageUrl: "/assets/images",
      extraFrontMatter: [],
    });
  });

  it("lists Jekyll's layouts without Page bundle, with its default marked", () => {
    const jekyll = p.pathLayouts("_posts", date, "jekyll");
    expect(jekyll.map((l) => l.label)).toEqual(["By date", "Flat", "Date-prefixed (default)"]);
    expect(jekyll[2].example).toBe("_posts/2026-01-05-my-post.md");
    expect(p.pathLayouts("content", date).map((l) => l.label)).toEqual([
      "By date (default)",
      "Flat",
      "Page bundle",
      "Date-prefixed",
    ]);
  });
});

describe("switching generator", () => {
  // The form as /settings fills it for a fresh Hugo user
  const fresh = {
    content_dir: "content",
    path_preset: "{yyyy}/{mm}/{dd}/{slug}.md",
    front_matter: "toml",
    image_dir: "",
    image_url: "",
    extra_front_matter: "",
  };
  const pick = ({
    contentDir,
    pathTemplate,
    frontMatter,
    imageDir,
    imageUrl,
    extraFrontMatter,
    dateKey,
    tagsKey,
  }) => ({
    contentDir,
    pathTemplate,
    frontMatter,
    imageDir,
    imageUrl,
    extraFrontMatter,
    dateKey,
    tagsKey,
  });

  it("gives exactly Jekyll's defaults from fresh Hugo defaults", () => {
    const { values, errors, changed } = p.parseSettingsForm(
      { ...fresh, generator: "jekyll" },
      "hugo",
    );
    expect(errors).toEqual([]);
    expect(pick(values)).toEqual(p.GENERATOR_DEFAULTS.jekyll);
    expect(values.extraFrontMatterText).toBe("layout: post");
    expect(changed).toEqual([
      "contentDir",
      "pathTemplate",
      "frontMatter",
      "imageDir",
      "imageUrl",
      "extraFrontMatter",
    ]);
    expect(p.switchNotice("jekyll", changed)).toBe(
      "Changed to Jekyll's defaults: content folder, file layout, front matter, photo folder, photo URL prefix, extra front matter.",
    );
  });

  it("keeps the fields the user changed", () => {
    const form = {
      ...fresh,
      generator: "jekyll",
      content_dir: "site/_posts",
      path_preset: "{slug}.md",
    };
    const { values, errors, changed } = p.parseSettingsForm(form, "hugo");
    expect(errors).toEqual([]);
    expect(values.contentDir).toBe("site/_posts");
    expect(values.pathTemplate).toBe("{slug}.md");
    expect(values.frontMatter).toBe("yaml");
    expect(changed).not.toContain("contentDir");
    expect(changed).not.toContain("pathTemplate");
  });

  it("goes back from Jekyll's defaults to Hugo's", () => {
    const jekyll = {
      generator: "hugo",
      content_dir: "_posts",
      path_preset: "{yyyy}-{mm}-{dd}-{slug}.md",
      front_matter: "yaml",
      image_dir: "assets/images",
      image_url: "/assets/images",
      extra_front_matter: "layout: post",
    };
    const { values, errors } = p.parseSettingsForm(jekyll, "jekyll");
    expect(errors).toEqual([]);
    expect(pick(values)).toEqual(p.GENERATOR_DEFAULTS.hugo);
    expect(values.extraFrontMatterText).toBe("");
  });

  it("changes nothing without a switch, or between Hugo and Other", () => {
    expect(p.parseSettingsForm({ ...fresh, generator: "hugo" }, "hugo").changed).toEqual([]);
    expect(p.parseSettingsForm({ ...fresh, generator: "other" }, "hugo").changed).toEqual([]);
    const { values, changed } = p.parseSettingsForm({ ...fresh, generator: "hugo" });
    expect(changed).toEqual([]);
    expect(values.contentDir).toBe("content");
  });

  it("names only known fields and generators in the notice", () => {
    expect(p.switchNotice("jekyll", [])).toBe("");
    expect(p.switchNotice("jekyll", ["toString", "<b>"])).toBe("");
    expect(p.switchNotice("gatsby", ["contentDir"])).toBe("");
    expect(p.switchNotice("hugo", ["imageUrl"])).toBe(
      "Changed to Hugo's defaults: photo URL prefix.",
    );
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

  it("names a note whose title gives no slug like an untitled one, with no empty segment", () => {
    const at = new Date(2026, 0, 5, 14, 30, 5);
    for (const { template } of p.PATH_PRESETS) {
      const path = p.notePath("content/notes", template, at, "🙂", "");
      expect(path.split("/")).not.toContain("");
      expect(path).not.toContain("/.md");
      expect(path).toContain("143005");
    }
    expect(p.notePath("c", null, at, "🙂", "Good morning")).toBe(
      "c/2026/01/05/good-morning-143005.md",
    );
    const later = new Date(2026, 0, 5, 18, 0, 0);
    expect(p.notePath("c", null, later, "!!!")).not.toBe(p.notePath("c", null, at, "🙂"));
  });

  it("lists every preset with an example path", () => {
    expect(p.pathLayouts("blog", date).map((layout) => layout.example)).toEqual([
      "blog/2026/01/05/my-post.md",
      "blog/my-post.md",
      "blog/my-post/index.md",
      "blog/2026-01-05-my-post.md",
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

  it("links a note whose title gives no slug to the same slug as its file", () => {
    const at = new Date(2026, 0, 5, 14, 30, 5);
    const template = p.defaultUrlTemplate("https://blog.example");
    const url = p.postUrl(template, at, "🙂", "");
    expect(url).toBe("https://blog.example/notes/2026/01/05/143005/");
    expect(url.slice("https://".length)).not.toContain("//");
    expect(p.postUrl("https://blog.example/{slug}/", at, "🙂", "")).toBe(
      "https://blog.example/143005/",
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
    const base = { generator: "hugo", content_dir: "c", front_matter: "toml" };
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
      generator: "hugo",
      content_dir: " content/notes/ ",
      path_preset: "{slug}/index.md",
      front_matter: "toml",
      url_template: " ",
      branch: " main ",
      draft: "on",
    });
    expect(errors).toEqual([]);
    expect(values).toEqual({
      generator: "hugo",
      contentDir: "content/notes",
      pathTemplate: "{slug}/index.md",
      frontMatter: "toml",
      urlTemplate: "",
      branch: "main",
      siteSkipsDrafts: false,
      draft: true,
      imageDir: "",
      imageUrl: "",
      extraFrontMatter: [],
      extraFrontMatterText: "",
      dateKey: "date",
      tagsKey: "tags",
      descriptionKey: null,
    });
    expect(p.parseSettingsForm({ content_dir: ["x"] }).errors).toHaveLength(4);
  });

  it("reads the photo folder and URL prefix, trimmed and without trailing slashes", () => {
    const form = {
      generator: "jekyll",
      content_dir: "_posts",
      path_preset: "{slug}.md",
      front_matter: "yaml",
    };
    const parse = (fields) => p.parseSettingsForm({ ...form, ...fields });
    const { values, errors } = parse({
      image_dir: " assets/images/ ",
      image_url: " /myrepo/assets/images// ",
    });
    expect(errors).toEqual([]);
    expect(values).toMatchObject({ imageDir: "assets/images", imageUrl: "/myrepo/assets/images" });
    // A lone / trims to empty, which means the default
    expect(parse({ image_url: "/" }).values.imageUrl).toBe("");
    expect(parse({ image_dir: "../x", image_url: "images" }).errors).toEqual([
      "The photo folder can't contain . or .. segments.",
      "The photo URL prefix must start with /, such as /images or /assets/images.",
    ]);
  });

  it("accepts empty or relative photo folders, with the content folder's rules", () => {
    for (const ok of ["", "static/images", "assets/images", "a.b/c_d-2"]) {
      expect(p.imageDirError(ok)).toBeNull();
    }
    expect(p.imageDirError("/static")).toBe("The photo folder must be relative (no leading /).");
    expect(p.imageDirError("a/./b")).toBe("The photo folder can't contain . or .. segments.");
    expect(p.imageDirError(`${"a".repeat(201)}`)).toMatch(/Enter a photo folder/);
    for (const bad of ["a//b", "a b", "a\\b", "%2e%2e"]) {
      expect(p.imageDirError(bad)).toMatch(/letters, digits/);
    }
    // The content folder's messages are unchanged
    expect(p.contentDirError("")).toBe("Enter a content folder, such as content or content/posts.");
    expect(p.contentDirError("/c")).toBe("The content folder must be relative (no leading /).");
  });

  it("accepts empty or plain site-path photo URL prefixes", () => {
    for (const ok of ["", "/images", "/assets/images", "/myrepo/assets/images", "/a.b_c-d"]) {
      expect(p.imageUrlError(ok)).toBeNull();
    }
  });

  it.each([
    ["images", /must start with \//],
    ["https://cdn.example/images", /must start with \//],
    ["//cdn.example/images", /letters, digits/],
    ["/images/", /can't end with \//],
    ["/", /can't end with \//],
    ["/../images", /\. or \.\. segments/],
    ["/a/./b", /\. or \.\. segments/],
    ["/a//b", /letters, digits/],
    ["/a b", /letters, digits/],
    ["/a?b", /letters, digits/],
    ["/a%20b", /letters, digits/],
    ["/a\\b", /letters, digits/],
    [`/${"a".repeat(200)}`, /too long/],
  ])("rejects the photo URL prefix %j", (prefix, message) => {
    expect(p.imageUrlError(prefix)).toMatch(message);
  });

  it("reads the extra front matter field, keeping the typed text", () => {
    const form = { generator: "jekyll", content_dir: "_posts", path_preset: "{slug}.md" };
    const text = "layout: post\n";
    const { values, errors } = p.parseSettingsForm({
      ...form,
      front_matter: "yaml",
      extra_front_matter: text,
    });
    expect(errors).toEqual([]);
    expect(values.extraFrontMatter).toEqual([{ key: "layout", value: "post" }]);
    expect(values.extraFrontMatterText).toBe(text);
    const bad = p.parseSettingsForm({
      ...form,
      front_matter: "yaml",
      extra_front_matter: "date: x",
    });
    expect(bad.errors).toEqual([
      "Homepost writes date itself, so it can't be an extra front matter key.",
    ]);
    expect(bad.values.extraFrontMatterText).toBe("date: x");
    expect(p.parseSettingsForm({ ...form, extra_front_matter: ["a: b"] }).values).toMatchObject({
      extraFrontMatter: [],
      extraFrontMatterText: "",
    });
  });

  it("reads the date and tags keys, refusing ones that aren't offered", () => {
    const form = {
      generator: "hugo",
      content_dir: "c",
      path_preset: "{slug}.md",
      front_matter: "toml",
    };
    for (const dateKey of p.DATE_KEYS) {
      for (const tagsKey of p.TAGS_KEYS) {
        const { values, errors } = p.parseSettingsForm({
          ...form,
          date_key: dateKey,
          tags_key: ` ${tagsKey} `,
        });
        expect(errors).toEqual([]);
        expect(values).toMatchObject({ dateKey, tagsKey });
      }
    }
    // A form without the selects keeps the defaults
    expect(p.parseSettingsForm(form).values).toMatchObject({ dateKey: "date", tagsKey: "tags" });
    const bad = p.parseSettingsForm({ ...form, date_key: "created", tags_key: "Tags" });
    expect(bad.errors).toEqual([
      "Choose a date key: date, pubDate, publishDate, pubDatetime.",
      "Choose a tags key: tags, categories, keywords, none.",
    ]);
    expect(p.parseSettingsForm({ ...form, date_key: ["date"] }).values.dateKey).toBe("date");
  });

  it("refuses extra front matter that repeats the chosen date or tags key", () => {
    const form = {
      generator: "hugo",
      content_dir: "c",
      path_preset: "{slug}.md",
      front_matter: "toml",
    };
    const parse = (fields) => p.parseSettingsForm({ ...form, ...fields });
    expect(parse({ date_key: "publishDate", extra_front_matter: "publishDate: x" }).errors).toEqual(
      ["Homepost writes publishDate itself, so it can't be an extra front matter key."],
    );
    expect(parse({ tags_key: "keywords", extra_front_matter: "keywords: [a]" }).errors).toEqual([
      "Homepost writes keywords itself, so it can't be an extra front matter key.",
    ]);
    const freed = parse({ date_key: "pubDate", tags_key: "none", extra_front_matter: "tags: [n]" });
    expect(freed.errors).toEqual([]);
    expect(freed.values.extraFrontMatter).toEqual([{ key: "tags", value: ["n"] }]);
  });

  it("reads the description key: none or empty is null, unknown ones are refused", () => {
    const form = {
      generator: "hugo",
      content_dir: "c",
      path_preset: "{slug}.md",
      front_matter: "toml",
    };
    const parse = (fields) => p.parseSettingsForm({ ...form, ...fields });
    for (const key of p.DESCRIPTION_KEYS) {
      const { values, errors } = parse({ description_key: ` ${key} ` });
      expect(errors).toEqual([]);
      expect(values.descriptionKey).toBe(key);
    }
    for (const none of [undefined, "", "none", ["summary"]]) {
      const { values, errors } = parse({ description_key: none });
      expect(errors).toEqual([]);
      expect(values.descriptionKey).toBeNull();
    }
    expect(parse({ description_key: "title" }).errors).toEqual([
      "Choose a description key: none, description, summary, excerpt.",
    ]);
  });

  it("refuses extra front matter that repeats the chosen description key", () => {
    const form = {
      generator: "hugo",
      content_dir: "c",
      path_preset: "{slug}.md",
      front_matter: "toml",
    };
    const parse = (fields) => p.parseSettingsForm({ ...form, ...fields });
    expect(parse({ description_key: "excerpt", extra_front_matter: "Excerpt: x" }).errors).toEqual([
      "Homepost writes Excerpt itself, so it can't be an extra front matter key.",
    ]);
    // An unchosen one is free
    const freed = parse({ description_key: "summary", extra_front_matter: "description: x" });
    expect(freed.errors).toEqual([]);
    expect(parse({ extra_front_matter: "summary: x" }).errors).toEqual([]);
    // None of them can be the date or tags key
    for (const key of p.DESCRIPTION_KEYS) {
      expect(p.DATE_KEYS).not.toContain(key);
      expect(p.TAGS_KEYS).not.toContain(key);
    }
  });

  it("refuses Page bundle and TOML for Jekyll and allows them for Hugo and Other", () => {
    const form = { content_dir: "_posts", path_preset: "{slug}/index.md", front_matter: "toml" };
    expect(p.parseSettingsForm({ ...form, generator: "jekyll" }).errors).toEqual([
      "Jekyll can't keep photos next to a post, so choose a layout other than Page bundle.",
      "Jekyll reads only YAML front matter, so choose YAML.",
    ]);
    const custom = { ...form, path_preset: "custom", path_template: "{yyyy}/{slug}/index.md" };
    expect(p.parseSettingsForm({ ...custom, generator: "jekyll" }).errors[0]).toMatch(
      /Page bundle/,
    );
    for (const generator of ["hugo", "other"]) {
      expect(p.parseSettingsForm({ ...form, generator }).errors).toEqual([]);
    }
    expect(p.offersPageBundle("jekyll")).toBe(false);
    expect(p.offersToml("hugo")).toBe(true);
  });

  it("refuses TOML and page bundles for Hexo, and keeps its draft default", () => {
    const form = { generator: "hexo", content_dir: "source/_posts", path_preset: "{slug}.md" };
    expect(p.parseSettingsForm({ ...form, front_matter: "toml" }).errors).toEqual([
      "Hexo reads YAML front matter, not TOML, so choose YAML.",
    ]);
    const bundle = { ...form, front_matter: "yaml", path_preset: "{slug}/index.md" };
    expect(p.parseSettingsForm(bundle).errors).toEqual([
      "Hexo keeps a post's photos in a folder named after it, not in a page bundle, so choose a layout other than Page bundle.",
    ]);
    const { values, errors } = p.parseSettingsForm({ ...form, front_matter: "yaml", draft: "on" });
    expect(errors).toEqual([]);
    expect(values).toMatchObject({ generator: "hexo", pathTemplate: "{slug}.md", draft: true });
    expect(p.offersToml("hexo")).toBe(false);
    expect(p.offersPageBundle("hexo")).toBe(false);
    expect(p.supportsDrafts("hexo")).toBe(true);
    expect(p.pathLayouts("source/_posts", new Date(), "hexo").map((l) => l.label)).toEqual([
      "By date",
      "Flat (default)",
      "Date-prefixed",
    ]);
  });

  it("fills in Hexo's defaults, with drafts", () => {
    expect(p.publishingSettings({ generator: "hexo", draft: true }, {})).toMatchObject({
      generator: "hexo",
      contentDir: "source/_posts",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      imageDir: "source/images",
      imageUrl: "/images",
      draft: true,
    });
  });

  it("keeps the post URL template and hexo deploy from the setup form for Hexo only", () => {
    const body = {
      content_dir: "_posts",
      url_template: "https://h.example/{slug}/",
      image_url: "/x/images",
      hexo_deploys: "on",
    };
    const { values, errors } = p.parseSetupForm({ ...body, generator: "hexo" });
    expect(errors).toEqual([]);
    // _posts is Jekyll's default folder, so it follows the site type
    expect(values).toMatchObject({
      contentDir: "source/_posts",
      urlTemplate: "https://h.example/{slug}/",
      imageUrl: "/images",
      hexoDeploys: true,
    });
    const other = p.parseSetupForm({ ...body, generator: "other" }).values;
    expect(other).toMatchObject({ urlTemplate: null, hexoDeploys: false });
    expect(
      p.parseSetupForm({ ...body, generator: "hexo", url_template: "http://x" }).errors,
    ).toEqual(["The post URL template must be an https URL."]);
  });

  it("refuses TOML for Eleventy and allows its page bundles", () => {
    const form = {
      generator: "eleventy",
      content_dir: "content/blog",
      path_preset: "{slug}/index.md",
    };
    expect(p.parseSettingsForm({ ...form, front_matter: "toml" }).errors).toEqual([
      "Eleventy reads YAML front matter by default, so choose YAML.",
    ]);
    const { values, errors } = p.parseSettingsForm({ ...form, front_matter: "yaml", draft: "on" });
    expect(errors).toEqual([]);
    expect(values).toMatchObject({ generator: "eleventy", pathTemplate: "{slug}/index.md" });
    // Without the "leaves out draft: true pages" box, Eleventy has no drafts
    expect(values.draft).toBe(false);
    expect(values.siteSkipsDrafts).toBe(false);
    expect(p.offersToml("eleventy")).toBe(false);
    expect(p.offersPageBundle("eleventy")).toBe(true);
    expect(p.supportsDrafts("eleventy")).toBe(false);
  });

  it("reads the Eleventy drafts box, and the draft default only with it ticked", () => {
    const form = {
      generator: "eleventy",
      content_dir: "content/blog",
      path_preset: "{slug}.md",
      front_matter: "yaml",
    };
    const ticked = p.parseSettingsForm({ ...form, site_skips_drafts: "on", draft: "on" });
    expect(ticked.errors).toEqual([]);
    expect(ticked.values).toMatchObject({ siteSkipsDrafts: true, draft: true });
    const unticked = p.parseSettingsForm({ ...form, draft: "on" }).values;
    expect(unticked).toMatchObject({ siteSkipsDrafts: false, draft: false });
    // Ignored for the other generators
    const hugo = p.parseSettingsForm({ ...form, generator: "hugo", site_skips_drafts: "on" });
    expect(hugo.values.siteSkipsDrafts).toBe(false);
  });

  it("fills in the Eleventy defaults when switching from Hugo's fresh defaults", () => {
    const fresh = p.publishingSettings({}, {});
    const { values, errors, changed } = p.parseSettingsForm(
      {
        generator: "eleventy",
        content_dir: fresh.contentDir,
        path_preset: fresh.pathTemplate,
        // Hugo's TOML is replaced before it is checked
        front_matter: fresh.frontMatter,
        image_dir: "",
        image_url: "",
      },
      "hugo",
    );
    expect(errors).toEqual([]);
    expect(values).toMatchObject({
      contentDir: "content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      imageDir: "public/images",
      // Hugo and Eleventy both link photos as /images, so the empty field stays the default
      imageUrl: "",
      extraFrontMatter: [],
    });
    expect(changed).toEqual(["contentDir", "pathTemplate", "frontMatter", "imageDir"]);
  });

  it("accepts the seven site generators and rejects anything else", () => {
    const form = {
      content_dir: "content",
      path_preset: "{slug}.md",
      front_matter: "yaml",
      draft: "on",
    };
    for (const generator of ["hugo", "jekyll", "eleventy", "hexo", "zola", "astro", "other"]) {
      const { values, errors } = p.parseSettingsForm({ ...form, generator });
      expect(errors).toEqual([]);
      expect(values.generator).toBe(generator);
      // Hugo, Jekyll, Hexo and Zola keep a ticked draft box (a crafted form on another site can't
      // save one)
      expect(values.draft).toBe(["hugo", "jekyll", "hexo", "zola"].includes(generator));
    }
    for (const generator of [undefined, "", "gatsby", ["hugo"]]) {
      expect(p.parseSettingsForm({ ...form, generator }).errors).toEqual([
        "Choose Hugo, Jekyll, Eleventy, Hexo, Zola, Astro or Other Markdown site.",
      ]);
    }
  });
});

describe("parseFrontMatterFields", () => {
  const parse = p.parseFrontMatterFields;
  const ok = (text) => {
    const { fields, errors } = parse(text);
    expect(errors).toEqual([]);
    return fields;
  };

  it("reads nothing from an empty, blank or missing field", () => {
    for (const text of ["", "  \n\n \r\n", undefined, null, ["layout: post"]]) {
      expect(parse(text)).toEqual({ fields: [], errors: [] });
    }
  });

  it("reads each value type, in order, skipping blank lines", () => {
    const text = "layout: post\n\n  comments: true \r\nmath: false\r\ncategories: [notes, diy]\n";
    expect(ok(text)).toEqual([
      { key: "layout", value: "post" },
      { key: "comments", value: true },
      { key: "math", value: false },
      { key: "categories", value: ["notes", "diy"] },
    ]);
  });

  it("trims one pair of surrounding quotes, leaving quoted booleans and lists as strings", () => {
    expect(ok(`a: "true"\nb: 'false'\nc: "[x, y]"\nd: ""\ne: "a "b" c"\nf: "x'\ng: "`)).toEqual([
      { key: "a", value: "true" },
      { key: "b", value: "false" },
      { key: "c", value: "[x, y]" },
      { key: "d", value: "" },
      { key: "e", value: 'a "b" c' },
      { key: "f", value: `"x'` },
      { key: "g", value: '"' },
    ]);
  });

  it("keeps everything after the first colon, and # and backslashes, as the value", () => {
    expect(ok("note: a: b # not a comment \\n")).toEqual([
      { key: "note", value: "a: b # not a comment \\n" },
    ]);
  });

  it("reads lists with quoted, spaced and empty items", () => {
    expect(ok(`a: []\nb: [ x ,"y z", 'w' ]\nc: [true]\nd: [one]`)).toEqual([
      { key: "a", value: [] },
      { key: "b", value: ["x", "y z", "w"] },
      { key: "c", value: ["true"] },
      { key: "d", value: ["one"] },
    ]);
  });

  it("accepts keys with letters, digits, _ and -", () => {
    expect(ok("_a: 1\nB-2_c: 2").map((f) => f.key)).toEqual(["_a", "B-2_c"]);
  });

  it.each([
    ["layout post", /key: value, one per line/],
    [": post", /key \(empty\) must start/],
    ["1layout: post", /key 1layout must start with a letter or _/],
    ["-x: post", /key -x must start/],
    ["lay out: post", /key lay out must start/],
    ["lay.out: post", /key lay\.out must start/],
    ["layout: ", /Give the front matter key layout a value/],
    ["title: Mine", /Homepost writes title itself/],
    ["date: today", /Homepost writes date itself/],
    ["tags: [a]", /Homepost writes tags itself/],
    ["draft: true", /Homepost writes draft itself/],
    ["published: false", /Homepost writes published itself/],
    ["Title: Mine", /Homepost writes Title itself/],
    ["layout: a\nlayout: b", /key layout is there more than once/],
    ["layout: a\nLayout: b", /key Layout is there more than once/],
    [`layout: ${"a".repeat(201)}`, /value for layout to 200 characters/],
    [`layout: "${"a".repeat(201)}"`, /value for layout to 200 characters/],
    [`tags_x: [${"a".repeat(201)}]`, /each item for tags_x to 200 characters/],
    [`list: [${Array(21).fill("a").join(", ")}]`, /at most 20 items/],
    [
      Array.from({ length: 21 }, (_, i) => `k${i}: v`).join("\n"),
      /at most 20 extra front matter keys/,
    ],
    [`a: ${"b".repeat(10000)}`, /too long/],
  ])("refuses %j", (text, message) => {
    const { fields, errors } = parse(text);
    expect(fields).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(message);
  });

  it("allows exactly 20 keys, 20 items and 200 characters", () => {
    const keys = Array.from({ length: 20 }, (_, i) => `k${i}: v`).join("\n\n");
    expect(ok(keys)).toHaveLength(20);
    expect(ok(`l: [${Array(20).fill("a").join(",")}]`)[0].value).toHaveLength(20);
    expect(ok(`s: ${"a".repeat(200)}`)[0].value).toHaveLength(200);
  });

  it("refuses the chosen date and tags keys, and frees the ones not chosen", () => {
    const keys = { dateKey: "pubDate", tagsKey: "categories" };
    expect(p.parseFrontMatterFields("pubDate: x", keys).errors).toEqual([
      "Homepost writes pubDate itself, so it can't be an extra front matter key.",
    ]);
    expect(p.parseFrontMatterFields("PUBDATE: x", keys).errors[0]).toMatch(/writes PUBDATE/);
    expect(p.parseFrontMatterFields("categories: [a]", keys).errors[0]).toMatch(
      /writes categories itself/,
    );
    for (const own of ["title: x", "draft: true", "published: false"]) {
      expect(p.parseFrontMatterFields(own, keys).errors).toHaveLength(1);
    }
    expect(p.parseFrontMatterFields("date: x\ntags: [a]", keys)).toEqual({
      fields: [
        { key: "date", value: "x" },
        { key: "tags", value: ["a"] },
      ],
      errors: [],
    });
    // With no tags written, a fixed tags list is an extra key like any other
    expect(p.parseFrontMatterFields("tags: [notes]", { tagsKey: "none" }).errors).toEqual([]);
    expect(p.parseFrontMatterFields("date: x", { tagsKey: "none" }).errors).toHaveLength(1);
  });

  it("reports every bad line and saves none", () => {
    const { fields, errors } = parse("layout: post\ntitle: x\nbad line\n");
    expect(fields).toEqual([]);
    expect(errors).toHaveLength(2);
  });

  it("shows saved fields in the form they are typed in, and reads them back the same", () => {
    const fields = [
      { key: "layout", value: "post" },
      { key: "comments", value: false },
      { key: "categories", value: ["notes", " spaced ", "'q", ""] },
      { key: "a", value: "true" },
      { key: "b", value: "[x]" },
      { key: "c", value: "" },
      { key: "d", value: ' "quoted" ' },
      { key: "e", value: "a: b # c" },
    ];
    const text = p.formatFrontMatterFields(fields);
    expect(text.split("\n")).toEqual([
      "layout: post",
      "comments: false",
      `categories: [notes, " spaced ", "'q", ""]`,
      'a: "true"',
      'b: "[x]"',
      'c: ""',
      `d: " "quoted" "`,
      "e: a: b # c",
    ]);
    expect(ok(text)).toEqual(fields);
    expect(p.formatFrontMatterFields(null)).toBe("");
    expect(p.formatFrontMatterFields([])).toBe("");
  });
});
