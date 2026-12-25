import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  samplePosts,
  frontMatterKeys,
  keysHomepostWrites,
  comparePosts,
  checkPosts,
} = require("./postCheck");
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
    expect(read).toEqual(["content/2024/01/02/a.md", "content/2024/01/01/b.md"]);
    expect(result.sampled).toBe(1);
    expect(result.missing.map(({ key }) => key)).toEqual(["image"]);
  });
});
