import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  samplePosts,
  frontMatterKeys,
  keysHomepostWrites,
  comparePosts,
  compareSchema,
  checkPosts,
  requiredKeys,
  schemaSettings,
  missingKeys,
} = require("./postCheck");
const { SCHEMA_PATHS, readContentSchema } = require("./contentSchema");
const { publishingSettings } = require("./publishing");

const settingsFor = (row) => publishingSettings(row, { hugo_host: "" });

describe("samplePosts", () => {
  it("takes the newest yyyy/mm/dd/ folders first", () => {
    const notes = (names) => names.split(" ").map((name) => `content/notes/${name}`);
    const paths = notes("2023/01/05/a.md 2024/12/31/b.md 2024/03/01/c/index.md 2022/07/07/d.md");
    paths.push(...notes("2024/06/10/e.md 2021/01/01/f.md"));
    expect(samplePosts(paths, "content/notes")).toEqual(
      notes(
        "2024/12/31/b.md 2024/06/10/e.md 2024/03/01/c/index.md 2023/01/05/a.md 2022/07/07/d.md",
      ),
    );
  });

  it("takes the newest yyyy-mm-dd- prefixes first, then undated files by name", () => {
    const posts = (names) => names.split(" ").map((name) => `_posts/${name}`);
    const paths = posts("2020-01-01-old.md about.md 2024-05-01-new.markdown zebra.md");
    expect(samplePosts(paths, "_posts/")).toEqual(
      posts("2024-05-01-new.markdown 2020-01-01-old.md zebra.md about.md"),
    );
  });

  it("takes the last flat files in name order", () => {
    const paths = ["a", "b", "c", "d", "e", "f", "g"].map((n) => `src/blog/${n}.md`);
    expect(samplePosts(paths, "src/blog")).toEqual(
      ["g", "f", "e", "d", "c"].map((n) => `src/blog/${n}.md`),
    );
  });

  it("skips _index.md, other folders and files that aren't Markdown", () => {
    const paths = ["content/_index.md", "content/posts/_index.md", "content/posts/hello.md"];
    paths.push(
      "content/posts/photo.jpg",
      "content/posts/data.json",
      "contentious/x.md",
      "README.md",
    );
    expect(samplePosts(paths, "content")).toEqual(["content/posts/hello.md"]);
  });

  it("samples the whole repo for an empty folder, and nothing from nothing", () => {
    expect(samplePosts(["a.md", "b.txt"], "")).toEqual(["a.md"]);
    expect(samplePosts([], "content")).toEqual([]);
  });
});

describe("frontMatterKeys", () => {
  it("reads YAML keys at column 0 only", () => {
    const text = `---
title: Hello
pubDate: 2024-01-01
heroImage: /a.jpg
tags:
  - one
  nested: no
author:
  name: Mona
# comment: no
---
Body`;
    expect(frontMatterKeys(text)).toEqual(["title", "pubDate", "heroImage", "tags", "author"]);
  });

  it("reads TOML keys before the first table, plus the table names", () => {
    const text = `+++
title = "Hello"
date = "2024-01-01"
draft = false
[taxonomies]
tags = ["a"]
[params.extra]
x = "y"
[[resources]]
src = "a.jpg"
+++
Body`;
    const keys = "title date draft taxonomies params resources".split(" ");
    expect(frontMatterKeys(text)).toEqual(keys);
  });

  it("finds nothing without front matter or its closing line", () => {
    expect(frontMatterKeys("Just a note\ntitle: no\n")).toEqual([]);
    expect(frontMatterKeys("---\ntitle: open\nBody")).toEqual([]);
    expect(frontMatterKeys("")).toEqual([]);
  });

  it("handles CRLF line endings and a byte order mark", () => {
    expect(frontMatterKeys("\uFEFF---\r\ntitle: a\r\ndate: b\r\n---\r\nBody\r\n")).toEqual([
      "title",
      "date",
    ]);
    expect(frontMatterKeys('+++\r\ntitle = "a"\r\n+++\r\n')).toEqual(["title"]);
  });

  it("stops at the closing line, so a --- in the body adds nothing", () => {
    const text = "---\ntitle: a\n---\nBody\n\n---\nsecret: no\n---\n";
    expect(frontMatterKeys(text)).toEqual(["title"]);
  });
});

describe("keysHomepostWrites", () => {
  it("writes title, date, tags and draft for Hugo's defaults", () => {
    expect(keysHomepostWrites(settingsFor({}))).toEqual(["title", "date", "tags", "draft"]);
  });

  it("writes title, date, tags and layout for Jekyll's defaults, published only on drafts", () => {
    const settings = settingsFor({
      generator: "jekyll",
      extraFrontMatter: [{ key: "layout", value: "post" }],
    });
    expect(keysHomepostWrites(settings)).toEqual(["title", "date", "tags", "layout"]);
  });

  it("writes a custom date key and the description", () => {
    const settings = settingsFor({
      generator: "other",
      dateKey: "pubDate",
      tagsKey: "none",
      descriptionKey: "description",
    });
    expect(keysHomepostWrites(settings)).toEqual(["title", "pubDate", "description"]);
  });
});

describe("comparePosts", () => {
  const astro = (extra = "") =>
    `---\ntitle: A\ndescription: B\npubDate: 2024-01-01\nheroImage: /a.jpg\n${extra}---\nBody\n`;

  it("lists the keys every post has, which Homepost writes, and hints for the rest", () => {
    const result = comparePosts([astro("updatedDate: x\n"), astro()], settingsFor({}));
    expect(result.sampled).toBe(2);
    expect(result.common).toEqual(["title", "description", "pubDate", "heroImage"]);
    expect(result.written).toEqual(["title"]);
    expect(result.missing).toEqual([
      { key: "description", hint: expect.stringMatching(/description/) },
      { key: "pubDate", hint: "Choose pubDate as the date key." },
      { key: "heroImage", hint: expect.stringMatching(/extra front matter/) },
    ]);
  });

  it("has nothing missing once the settings match", () => {
    const settings = settingsFor({
      dateKey: "pubDate",
      descriptionKey: "description",
      extraFrontMatter: [{ key: "heroImage", value: "/default.jpg" }],
    });
    expect(comparePosts([astro()], settings).missing).toEqual([]);
  });

  it("says nothing is shared when there are no samples", () => {
    expect(comparePosts([], settingsFor({}))).toEqual({
      sampled: 0,
      common: [],
      written: [],
      missing: [],
    });
  });
});

describe("checkPosts", () => {
  it("reads the sampled posts from the reader, leaving out unreadable ones", async () => {
    const files = {
      "content/2024/01/02/a.md": "+++\ntitle = 'a'\nimage = 'x'\n+++\n",
      "content/2024/01/01/b.md": null, //over 64 KB
    };
    const read = [];
    const reader = {
      listMarkdown: async (dir) => (dir === "content" ? Object.keys(files) : []),
      readFile: async (path) => {
        read.push(path);
        return files[path];
      },
    };
    const result = await checkPosts(reader, settingsFor({ contentDir: "content" }));
    expect(read).toEqual([...SCHEMA_PATHS, "content/2024/01/02/a.md", "content/2024/01/01/b.md"]);
    expect(result.source).toBe("posts");
    expect(result.sampled).toBe(1);
    expect(result.missing.map(({ key }) => key)).toEqual(["image"]);
  });

  it("uses the content schema when there is one, without reading posts", async () => {
    const reader = {
      listMarkdown: async () => {
        throw new Error("posts shouldn't be listed");
      },
      readFile: async (path) =>
        path === "src/content.config.mjs"
          ? "const blog = defineCollection({ schema: z.object({ title: z.string() }) });"
          : null,
    };
    const result = await checkPosts(reader, settingsFor({ contentDir: "src/content/blog" }));
    expect(result).toEqual({
      source: "schema",
      schemaPath: "src/content.config.mjs",
      collection: "blog",
      required: [{ key: "title", type: "string", written: true, fits: true }],
      unfilled: [],
      mismatched: [],
    });
  });
});

describe("compareSchema", () => {
  const field = (key, type, required = true, values) => ({ key, type, required, values });
  const astro = settingsFor({
    generator: "astro",
    dateKey: "pubDate",
    descriptionKey: "description",
  });

  it("lists each required key and whether Homepost writes it with the right type", () => {
    const schema = {
      collection: "blog",
      keys: [
        field("title", "string"),
        field("description", "string"),
        field("pubDate", "date"),
        field("updatedDate", "date", false),
        field("heroImage", "image", false),
        field("tags", "stringList", false),
      ],
    };
    expect(compareSchema(schema, astro)).toEqual({
      source: "schema",
      collection: "blog",
      required: [
        { key: "title", type: "string", written: true, fits: true },
        { key: "description", type: "string", written: true, fits: true },
        { key: "pubDate", type: "date", written: true, fits: true },
      ],
      unfilled: [],
      mismatched: [],
    });
  });

  describe("with Astro's examples/blog schema", () => {
    // withastro/astro examples/blog/src/content.config.ts
    const ASTRO_BLOG = `import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const blog = defineCollection({
	loader: glob({ base: './src/content/blog', pattern: '**/*.{md,mdx}' }),
	schema: ({ image }) =>
		z.object({
			title: z.string(),
			description: z.string(),
			pubDate: z.coerce.date(),
			updatedDate: z.coerce.date().optional(),
			heroImage: image().optional(),
		}),
});

export const collections = { blog };
`;
    const schema = readContentSchema(ASTRO_BLOG, "src/content/blog");
    const summary = (result) => ({
      required: result.required.map(({ key, written, fits }) => [key, written, fits]),
      unfilled: result.unfilled.map(({ key }) => key),
      mismatched: result.mismatched,
    });

    it("gives the settings it calls for: pubDate, description and heroImage, tags kept", () => {
      expect(schemaSettings(schema)).toEqual({
        dateKey: "pubDate",
        descriptionKey: "description",
        imageKey: "heroImage",
        fromSchema: ["pubDate", "description", "heroImage"],
      });
      const keys = [
        field("pubDatetime", "date"),
        field("summary", "number"),
        field("excerpt", "string", false),
        field("keywords", "stringList"),
      ];
      expect(schemaSettings({ keys }).fromSchema).toEqual(["pubDatetime", "excerpt", "keywords"]);
    });

    it("with Hugo's date key and no description, names pubDate and description as unfilled", () => {
      const result = compareSchema(schema, settingsFor({ generator: "astro", dateKey: "date" }));
      expect(summary(result)).toEqual({
        required: [
          ["title", true, true],
          ["description", false, false],
          ["pubDate", false, false],
        ],
        unfilled: ["description", "pubDate"],
        mismatched: [],
      });
      expect(result.unfilled[1].hint).toBe("Choose pubDate as the date key.");
    });

    it("with pubDate as the date key and the description on, fills every required key", () => {
      const result = compareSchema(
        schema,
        settingsFor({ generator: "astro", dateKey: "pubDate", descriptionKey: "description" }),
      );
      expect(summary(result)).toEqual({
        required: [
          ["title", true, true],
          ["description", true, true],
          ["pubDate", true, true],
        ],
        unfilled: [],
        mismatched: [],
      });
    });

    it("with pubDate as the date key and the description off, names the description", () => {
      const result = compareSchema(schema, settingsFor({ generator: "astro", dateKey: "pubDate" }));
      expect(summary(result).unfilled).toEqual(["description"]);
      expect(result.required.find(({ key }) => key === "pubDate").fits).toBe(true);
    });
  });

  it("names required keys Homepost can't fill, with hints", () => {
    const schema = {
      collection: "blog",
      keys: [
        field("date", "date"),
        field("updated", "date"),
        field("heroImage", "image"),
        field("kind", "enum", true, ["note", "post"]),
        field("author", "string"),
      ],
    };
    const result = compareSchema(schema, astro);
    expect(result.required.every(({ written }) => !written)).toBe(true);
    expect(result.unfilled).toEqual([
      { key: "date", hint: "Choose date as the date key." },
      { key: "updated", hint: expect.stringContaining("can't write a date under this name") },
      { key: "heroImage", hint: expect.stringContaining("mark it .optional()") },
      { key: "kind", hint: "Add it as extra front matter with one of: note, post." },
      { key: "author", hint: "Add it as extra front matter, such as author: value." },
    ]);
  });

  it("names keys Homepost writes with another type, required or not", () => {
    const settings = settingsFor({
      generator: "astro",
      tagsKey: "categories",
      extraFrontMatter: [
        { key: "kind", value: "essay" },
        { key: "featured", value: true },
        { key: "cover", value: "./cover.jpg" },
        { key: "series", value: "x" },
      ],
    });
    const schema = {
      collection: "blog",
      keys: [
        field("title", "boolean"),
        field("categories", "string", false),
        field("kind", "enum", true, ["note", "post"]),
        field("featured", "boolean"),
        field("cover", "image"),
        field("series", "unknown"),
      ],
    };
    const result = compareSchema(schema, settings);
    expect(result.mismatched).toEqual([
      { key: "title", expected: "true or false", writes: "text" },
      { key: "categories", expected: "text", writes: "a list of text" },
      { key: "kind", expected: "one of note, post", writes: "text" },
    ]);
    expect(result.required.map(({ key, written, fits }) => [key, written, fits])).toEqual([
      ["title", true, false],
      ["kind", true, false],
      ["featured", true, true],
      ["cover", true, true],
      ["series", true, true],
    ]);
    expect(result.unfilled).toEqual([]);
  });
});

describe("requiredKeys", () => {
  it("keeps the schema's required keys with their types", () => {
    const result = compareSchema(
      {
        collection: "blog",
        keys: [
          { key: "title", type: "string", required: true },
          { key: "heroImage", type: "image", required: false },
          { key: "pubDate", type: "date", required: true },
        ],
      },
      settingsFor({ generator: "other" }),
    );
    expect(requiredKeys(result)).toEqual({
      source: "schema",
      keys: [
        { key: "title", type: "string" },
        { key: "pubDate", type: "date" },
      ],
    });
  });

  it("keeps the keys every sampled post has, and nothing for an error or no keys", () => {
    const result = { source: "posts", ...comparePosts(["---\ntitle: a\ndate: b\n---\n"], {}) };
    expect(requiredKeys(result)).toEqual({
      source: "posts",
      keys: [{ key: "title" }, { key: "date" }],
    });
    expect(requiredKeys({ source: "posts", ...comparePosts([], {}) })).toBeNull();
    expect(requiredKeys({ error: "Couldn't read your posts" })).toBeNull();
    expect(
      requiredKeys({ source: "schema", required: [], unfilled: [], mismatched: [] }),
    ).toBeNull();
  });
});

describe("missingKeys", () => {
  const posts = (...keys) => ({ source: "posts", keys: keys.map((key) => ({ key })) });
  const other = (row = {}) => settingsFor({ generator: "other", ...row });
  const note = (fields = {}) => ({ title: "Hello", tags: "", draft: false, ...fields });

  it("needs nothing when no keys are saved", () => {
    expect(missingKeys(null, other(), note({ title: "" }))).toEqual([]);
    expect(missingKeys(posts(), other(), note({ title: "" }))).toEqual([]);
  });

  it("counts the title only when the note has one", () => {
    const required = posts("title", "date");
    expect(missingKeys(required, other(), note())).toEqual([]);
    expect(missingKeys(required, other(), note({ title: "" }))).toEqual(["title"]);
  });

  it("uses the chosen date key", () => {
    const required = posts("title", "pubDate");
    expect(missingKeys(required, other(), note())).toEqual(["pubDate"]);
    expect(missingKeys(required, other({ dateKey: "pubDate" }), note())).toEqual([]);
  });

  it("counts the description only when it is on", () => {
    const required = posts("description");
    expect(missingKeys(required, other(), note())).toEqual(["description"]);
    expect(missingKeys(required, other({ descriptionKey: "description" }), note())).toEqual([]);
  });

  it("counts extra front matter keys", () => {
    const required = posts("layout", "author");
    const settings = other({ extraFrontMatter: [{ key: "layout", value: "post" }] });
    expect(missingKeys(required, settings, note())).toEqual(["author"]);
  });

  it("counts Jekyll's published: false on drafts only", () => {
    const required = posts("published");
    const jekyll = settingsFor({ generator: "jekyll" });
    expect(missingKeys(required, jekyll, note())).toEqual(["published"]);
    expect(missingKeys(required, jekyll, note({ draft: true }))).toEqual([]);
  });

  it("names Zola's tables: [taxonomies] only with tags, [extra] for other keys", () => {
    const required = posts("title", "date", "draft", "taxonomies", "extra");
    const zola = settingsFor({ generator: "zola", extraFrontMatter: [{ key: "a", value: "b" }] });
    expect(missingKeys(required, zola, note({ tags: "x" }))).toEqual([]);
    expect(missingKeys(required, zola, note())).toEqual(["taxonomies"]);
    expect(missingKeys(required, settingsFor({ generator: "zola" }), note())).toEqual([
      "taxonomies",
      "extra",
    ]);
  });

  it("checks a schema's required keys, such as an image no note gets, photo or not", () => {
    const required = {
      source: "schema",
      keys: [
        { key: "title", type: "string" },
        { key: "pubDate", type: "date" },
        { key: "image", type: "image" },
      ],
    };
    const settings = other({ dateKey: "pubDate" });
    expect(missingKeys(required, settings, note())).toEqual(["image"]);
    // Photos are linked in the body, never in front matter
    expect(missingKeys(required, settings, note({ photos: 1 }))).toEqual(["image"]);
    const withImage = other({
      dateKey: "pubDate",
      extraFrontMatter: [{ key: "image", value: "/cover.jpg" }],
    });
    expect(missingKeys(required, withImage, note({ title: "" }))).toEqual(["title"]);
  });
});
