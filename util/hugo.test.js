import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

// Load the CommonJS modules with Node's require so they share one github module
const require = createRequire(import.meta.url);
const github = require("./github");
const { publishNote, formatOutput, sampleNoteFile } = require("./hugo");
const { publishingSettings } = require("./publishing");

const note = {
  title: "Hello world",
  note: "A note",
  tags: "hugo notes",
  date: new Date("2026-01-05T09:03:00.000Z"),
};

// Reads `key = value` lines from the front matter between the +++ fences
function frontMatter(output) {
  const lines = output.split("\n");
  expect(lines[0]).toBe("+++");
  const end = lines.indexOf("+++", 1);
  expect(end).toBeGreaterThan(0);
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const match = line.match(/^\s*(\w+) = (.*)$/);
    expect(match, `front matter line ${JSON.stringify(line)}`).not.toBeNull();
    fields[match[1]] = match[2];
  }
  return { fields, body: lines.slice(end + 1).join("\n") };
}

describe("formatOutput", () => {
  it("writes the same TOML bytes as before, and TOML is the default", () => {
    const expected = `+++
  title = "Hello world"
  date = "2026-01-05T09:03:00.000Z"
  tags = ["hugo","notes"]
  draft = false
+++
A note
`;
    expect(formatOutput(note, false)).toBe(expected);
    expect(formatOutput(note, false, "toml")).toBe(expected);
  });

  it("writes title, date, tags and draft as front matter, then only the note", () => {
    const { fields, body } = frontMatter(formatOutput(note, false));

    expect(fields).toEqual({
      title: '"Hello world"',
      date: '"2026-01-05T09:03:00.000Z"',
      tags: '["hugo","notes"]',
      draft: "false",
    });
    expect(body).toBe("A note\n");
  });

  it("sets the draft flag", () => {
    expect(frontMatter(formatOutput(note, true)).fields.draft).toBe("true");
  });

  it("escapes quotes, backslashes and newlines in the title", () => {
    const title = 'Say "hi" to C:\\path\nand a second line';
    const { fields } = frontMatter(formatOutput({ ...note, title }, false));

    // One line, every special character escaped, and it reads back as the original title
    expect(fields.title).toBe('"Say \\"hi\\" to C:\\\\path\\nand a second line"');
    expect(JSON.parse(fields.title)).toBe(title);
  });
});

describe("formatOutput of an untitled note", () => {
  it("has no title in its TOML front matter", () => {
    expect(formatOutput({ ...note, title: "" }, false)).toBe(`+++
  date = "2026-01-05T09:03:00.000Z"
  tags = ["hugo","notes"]
  draft = false
+++
A note
`);
  });
});

describe("formatOutput as YAML", () => {
  it("writes the same fields between --- fences", () => {
    expect(formatOutput(note, true, "yaml")).toBe(`---
title: "Hello world"
date: "2026-01-05T09:03:00.000Z"
tags: ["hugo", "notes"]
draft: true
---
A note
`);
  });

  it.each([
    ['Say "hi"', '"Say \\"hi\\""'],
    ["Title: with colon", '"Title: with colon"'],
    ["two\nlines\r\n", '"two\\nlines\\r\\n"'],
    ["--- fence\n---", '"--- fence\\n---"'],
    ["back\\slash # not a comment", '"back\\\\slash # not a comment"'],
    ["nul\u0000 bell\u0007 esc\u001b tab\t", '"nul\\u0000 bell\\u0007 esc\\u001b tab\\t"'],
    ["del\u007f next\u0085 sep\u2028\u2029", '"del\\u007f next\\u0085 sep\\u2028\\u2029"'],
    ["\ufeffbom", '"\\ufeffbom"'],
  ])("escapes %j as one double-quoted line", (title, expected) => {
    const lines = formatOutput({ ...note, title }, false, "yaml").split("\n");
    expect(lines[0]).toBe("---");
    expect(lines[1]).toBe(`title: ${expected}`);
    expect(lines[2]).toMatch(/^date: /);
    // Only printable ASCII is left, and it reads back as the original title
    expect(expected).toMatch(/^[\x20-\x7e]+$/);
    expect(JSON.parse(expected)).toBe(title);
  });

  it("leaves the title out of an untitled note", () => {
    expect(formatOutput({ ...note, title: "", tags: "" }, false, "yaml")).toBe(`---
date: "2026-01-05T09:03:00.000Z"
tags: []
draft: false
---
A note
`);
  });

  it("escapes tags the same way", () => {
    const output = formatOutput({ ...note, tags: 'a"b c:d' }, false, "yaml");
    expect(output.split("\n")[3]).toBe('tags: ["a\\"b", "c:d"]');
  });
});

describe("formatOutput of a note whose tags have no letters or digits", () => {
  const symbols = { ...note, tags: "🎉 --- #" };

  it("writes an empty TOML tag list", () => {
    expect(frontMatter(formatOutput(symbols, false)).fields.tags).toBe("[]");
  });

  it("writes an empty YAML tag list", () => {
    expect(formatOutput(symbols, false, "yaml").split("\n")[3]).toBe("tags: []");
  });

  it("keeps the tags that have one", () => {
    expect(frontMatter(formatOutput({ ...note, tags: "🎉 🎉party" }, false)).fields.tags).toBe(
      '["🎉party"]',
    );
  });
});

describe("formatOutput by site generator", () => {
  it.each(["toml", "yaml"])(
    "writes Hugo's draft key byte-identically, Hugo being the default (%s)",
    (format) => {
      for (const isDraft of [true, false]) {
        const byDefault = formatOutput(note, isDraft, format);
        expect(formatOutput(note, isDraft, format, "hugo")).toBe(byDefault);
        expect(byDefault).toContain(
          format === "yaml" ? `\ndraft: ${isDraft}\n` : `  draft = ${isDraft}\n`,
        );
      }
    },
  );

  it("writes published: false for a Jekyll draft, and nothing for a published note (YAML)", () => {
    expect(formatOutput(note, true, "yaml", "jekyll")).toBe(`---
title: "Hello world"
date: "2026-01-05T09:03:00.000Z"
tags: ["hugo", "notes"]
published: false
---
A note
`);
    expect(formatOutput(note, false, "yaml", "jekyll")).toBe(`---
title: "Hello world"
date: "2026-01-05T09:03:00.000Z"
tags: ["hugo", "notes"]
---
A note
`);
  });

  it("writes published = false for a Jekyll draft, and nothing for a published note (TOML)", () => {
    expect(formatOutput(note, true, "toml", "jekyll")).toBe(`+++
  title = "Hello world"
  date = "2026-01-05T09:03:00.000Z"
  tags = ["hugo","notes"]
  published = false
+++
A note
`);
    expect(formatOutput(note, false, "toml", "jekyll")).toBe(`+++
  title = "Hello world"
  date = "2026-01-05T09:03:00.000Z"
  tags = ["hugo","notes"]
+++
A note
`);
  });

  it("writes draft: true or false for an Eleventy site that leaves out drafts", () => {
    const skips = { siteSkipsDrafts: true };
    expect(formatOutput(note, true, "yaml", "eleventy", [], skips)).toBe(`---
title: "Hello world"
date: "2026-01-05T09:03:00.000Z"
tags: ["hugo", "notes"]
draft: true
---
A note
`);
    expect(formatOutput(note, false, "yaml", "eleventy", [], skips)).toContain(
      'tags: ["hugo", "notes"]\ndraft: false\n---',
    );
  });

  it("writes no draft key for an Eleventy site that may publish drafts", () => {
    for (const isDraft of [true, false]) {
      const output = formatOutput(note, isDraft, "yaml", "eleventy");
      expect(output).not.toContain("draft");
      expect(output).not.toContain("published");
    }
  });

  it("writes published: false for a Hexo draft and no line for a published Hexo note", () => {
    expect(formatOutput(note, true, "yaml", "hexo")).toContain("\npublished: false\n");
    expect(formatOutput(note, true, "yaml", "hexo")).not.toContain("draft");
    expect(formatOutput(note, false, "yaml", "hexo")).not.toMatch(/draft|published/);
  });

  it("ignores the Eleventy setting for Hugo and Jekyll", () => {
    for (const generator of ["hugo", "jekyll"]) {
      for (const isDraft of [true, false]) {
        expect(formatOutput(note, isDraft, "yaml", generator, [], { siteSkipsDrafts: true })).toBe(
          formatOutput(note, isDraft, "yaml", generator),
        );
      }
    }
  });

  it.each(["toml", "yaml"])("writes no draft or published key for Other (%s)", (format) => {
    for (const isDraft of [true, false]) {
      const output = formatOutput(note, isDraft, format, "other");
      expect(output).not.toContain("draft");
      expect(output).not.toContain("published");
      expect(output).toContain("tags");
    }
  });
});

describe("formatOutput with other date and tags key names", () => {
  const toml = (date, tags) => `+++
  title = "Hello world"
  ${date} = "2026-01-05T09:03:00.000Z"
${tags}  draft = false
+++
A note
`;
  const yaml = (date, tags) => `---
title: "Hello world"
${date}: "2026-01-05T09:03:00.000Z"
${tags}draft: false
---
A note
`;

  it("writes date and tags, byte-identically, by default and when chosen", () => {
    for (const format of ["toml", "yaml"]) {
      for (const generator of ["hugo", "jekyll", "eleventy", "other"]) {
        const before = formatOutput(note, false, format, generator);
        const keys = { dateKey: "date", tagsKey: "tags" };
        expect(formatOutput(note, false, format, generator, [], keys)).toBe(before);
        expect(formatOutput(note, false, format, generator, [], {})).toBe(before);
      }
    }
  });

  it.each(["date", "pubDate", "publishDate", "pubDatetime"])("writes the date as %s", (dateKey) => {
    expect(formatOutput(note, false, "toml", "hugo", [], { dateKey })).toBe(
      toml(dateKey, '  tags = ["hugo","notes"]\n'),
    );
    expect(formatOutput(note, false, "yaml", "hugo", [], { dateKey })).toBe(
      yaml(dateKey, 'tags: ["hugo", "notes"]\n'),
    );
  });

  it.each(["tags", "categories", "keywords"])("writes the tags as %s", (tagsKey) => {
    expect(formatOutput(note, false, "toml", "hugo", [], { tagsKey })).toBe(
      toml("date", `  ${tagsKey} = ["hugo","notes"]\n`),
    );
    expect(formatOutput(note, false, "yaml", "hugo", [], { tagsKey })).toBe(
      yaml("date", `${tagsKey}: ["hugo", "notes"]\n`),
    );
  });

  it("writes no tags line for none", () => {
    const keys = { dateKey: "pubDate", tagsKey: "none" };
    expect(formatOutput(note, false, "toml", "hugo", [], keys)).toBe(toml("pubDate", ""));
    expect(formatOutput(note, false, "yaml", "hugo", [], keys)).toBe(yaml("pubDate", ""));
  });

  it("writes the defaults for a key name that isn't offered, should one reach it", () => {
    const keys = { dateKey: "x: 1\nevil", tagsKey: "y" };
    expect(formatOutput(note, false, "yaml", "hugo", [], keys)).toBe(
      formatOutput(note, false, "yaml"),
    );
  });
});

describe("formatOutput with a description key", () => {
  const long = {
    ...note,
    note: 'Say "hi" to [Bob](https://bob.example)\\ today. Then **more**.\n\n![A](/images/a.jpg)',
  };

  it("writes no description line without a key, so output is unchanged", () => {
    for (const format of ["toml", "yaml"]) {
      const before = formatOutput(long, false, format);
      expect(formatOutput(long, false, format, "hugo", [], { descriptionKey: null })).toBe(before);
      expect(before).not.toMatch(/description|summary|excerpt/);
    }
  });

  it.each(["description", "summary", "excerpt"])("writes the first sentence as %s", (key) => {
    const options = { descriptionKey: key };
    expect(formatOutput(long, false, "toml", "hugo", [], options)).toBe(`+++
  title = "Hello world"
  ${key} = "Say \\"hi\\" to Bob\\\\ today."
  date = "2026-01-05T09:03:00.000Z"
  tags = ["hugo","notes"]
  draft = false
+++
${long.note}
`);
    expect(formatOutput(long, false, "yaml", "hugo", [], options)).toBe(`---
title: "Hello world"
${key}: "Say \\"hi\\" to Bob\\\\ today."
date: "2026-01-05T09:03:00.000Z"
tags: ["hugo", "notes"]
draft: false
---
${long.note}
`);
  });

  it("escapes the description like the title in YAML", () => {
    const odd = { ...note, note: "Line\u007fsep\u0085 here" };
    const out = formatOutput(odd, false, "yaml", "hugo", [], { descriptionKey: "summary" });
    expect(out).toContain('summary: "Line\\u007fsep\\u0085 here"\n');
  });

  it("writes an empty description for a photo-only note, and on an untitled one", () => {
    const photos = { ...note, title: "", note: "![A](photo:1)" };
    const options = { descriptionKey: "description" };
    expect(formatOutput(photos, false, "toml", "hugo", [], options)).toMatch(
      /^\+\+\+\n {2}description = ""\n {2}date = /,
    );
    expect(formatOutput(photos, false, "yaml", "hugo", [], options)).toMatch(
      /^---\ndescription: ""\ndate: /,
    );
  });

  it("writes no description for a key that isn't offered, should one reach it", () => {
    const options = { descriptionKey: "x: 1\nevil" };
    expect(formatOutput(long, false, "yaml", "hugo", [], options)).toBe(
      formatOutput(long, false, "yaml"),
    );
  });
});

describe("formatOutput with extra front matter", () => {
  const extra = [
    { key: "layout", value: "post" },
    { key: "comments", value: false },
    { key: "categories", value: ["notes", 'a "b"'] },
  ];
  // Values that try to leave their quotes or add a key of their own
  const tricky = [
    'say "hi"',
    "back\\slash\\",
    "a: b",
    "x # not a comment",
    '"\nlayout: evil',
    "end\\",
    "\u2028sep",
  ];

  it("writes the same bytes as before with no extra keys", () => {
    for (const format of ["toml", "yaml"]) {
      for (const generator of ["hugo", "jekyll", "other"]) {
        for (const isDraft of [true, false]) {
          const before = formatOutput(note, isDraft, format, generator);
          expect(formatOutput(note, isDraft, format, generator, [])).toBe(before);
        }
      }
    }
  });

  it("writes the keys after Homepost's own, in order, in TOML", () => {
    expect(formatOutput(note, false, "toml", "hugo", extra)).toBe(`+++
  title = "Hello world"
  date = "2026-01-05T09:03:00.000Z"
  tags = ["hugo","notes"]
  draft = false
  layout = "post"
  comments = false
  categories = ["notes","a \\"b\\""]
+++
A note
`);
  });

  it("writes the keys after Homepost's own, in order, in YAML", () => {
    expect(formatOutput(note, true, "yaml", "jekyll", extra)).toBe(`---
title: "Hello world"
date: "2026-01-05T09:03:00.000Z"
tags: ["hugo", "notes"]
published: false
layout: "post"
comments: false
categories: ["notes", "a \\"b\\""]
---
A note
`);
  });

  it.each(["toml", "yaml"])("keeps tricky values inside their quotes (%s)", (format) => {
    const fields = [
      ...tricky.map((value, i) => ({ key: `k${i}`, value })),
      { key: "list", value: tricky },
    ];
    const output = formatOutput(note, false, format, "hugo", fields);
    const fence = format === "yaml" ? "---" : "+++";
    const lines = output.split("\n");
    const end = lines.indexOf(fence, 1);
    const extraLines = lines.slice(5, end);
    // One line per key, nothing else: no value added a line or a key
    expect(extraLines).toHaveLength(fields.length);
    // s: TOML keeps U+2028 raw, and . wouldn't match it
    const pattern = format === "yaml" ? /^(\w+): (.*)$/s : /^ {2}(\w+) = (.*)$/s;
    extraLines.forEach((line, i) => {
      const [, key, value] = line.match(pattern);
      expect(key).toBe(fields[i].key);
      // TOML basic strings and YAML double-quoted scalars read these JSON escapes the same way
      expect(JSON.parse(value)).toEqual(fields[i].value);
    });
  });

  it("skips a key that isn't a plain name, should one reach it", () => {
    const fields = [
      { key: "a\nb", value: "x" },
      { key: "ok", value: "y" },
    ];
    expect(formatOutput(note, false, "yaml", "other", fields)).toContain(
      'tags: ["hugo", "notes"]\nok: "y"\n---',
    );
  });
});

describe("formatOutput for Zola", () => {
  it("writes the tags in a [taxonomies] table and a bare RFC 3339 date in TOML", () => {
    expect(formatOutput(note, false, "toml", "zola")).toBe(`+++
title = "Hello world"
date = 2026-01-05T09:03:00Z
draft = false
[taxonomies]
tags = ["hugo","notes"]
+++
A note
`);
  });

  it("writes draft = true at the top level for a draft", () => {
    const output = formatOutput(note, true, "toml", "zola");
    expect(output).toContain("\ndraft = true\n[taxonomies]\n");
  });

  it("puts extra front matter, and date and description keys Zola doesn't know, under [extra]", () => {
    const extra = [
      { key: "toc", value: true },
      { key: "author", value: 'Mona "M"' },
      { key: "series", value: ["a", "b"] },
    ];
    const text = { ...note, note: "First sentence. Second one." };
    expect(
      formatOutput(text, false, "toml", "zola", extra, {
        dateKey: "pubDate",
        descriptionKey: "summary",
      }),
    ).toBe(`+++
title = "Hello world"
draft = false
[taxonomies]
tags = ["hugo","notes"]
[extra]
summary = "First sentence."
pubDate = 2026-01-05T09:03:00Z
toc = true
author = "Mona \\"M\\""
series = ["a","b"]
+++
First sentence. Second one.
`);
    // description and date are Zola's own keys, so they stay at the top level
    const own = formatOutput(text, false, "toml", "zola", [], { descriptionKey: "description" });
    expect(own).toContain('title = "Hello world"\ndescription = "First sentence."\ndate = ');
    expect(own).not.toContain("[extra]");
  });

  it("writes an untitled note, or one without tags, with no title line or [taxonomies] table", () => {
    expect(formatOutput({ ...note, title: "", tags: "" }, false, "toml", "zola")).toBe(`+++
date = 2026-01-05T09:03:00Z
draft = false
+++
A note
`);
    // The tags key none writes no tags, for a site that defines no tags taxonomy
    const none = formatOutput(note, false, "toml", "zola", [], { tagsKey: "none" });
    expect(none).not.toContain("taxonomies");
    expect(none).not.toContain("hugo");
    // Another tags key names another taxonomy
    const categories = formatOutput(note, false, "toml", "zola", [], { tagsKey: "categories" });
    expect(categories).toContain('[taxonomies]\ncategories = ["hugo","notes"]\n');
  });

  it("writes the YAML equivalent: taxonomies and extra mappings", () => {
    const extra = [{ key: "toc", value: true }];
    expect(formatOutput(note, true, "yaml", "zola", extra)).toBe(`---
title: "Hello world"
date: "2026-01-05T09:03:00Z"
draft: true
taxonomies:
  tags: ["hugo", "notes"]
extra:
  toc: true
---
A note
`);
  });
});

describe("publishNote", () => {
  const toml = { contentDir: "content/notes", frontMatter: "toml", draft: false };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("commits the note under content/notes/YYYY/MM/DD/<slug>.md with the title as the message", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({ ok: true });
    const data = { ...note, title: "Don't panic: v1.0!", date: new Date(2026, 0, 5, 9, 3) };

    const target = { repo: "o/blog", token: "ghs_x", author: { name: "Mona", email: "m@x" } };

    await expect(publishNote(data, target, toml)).resolves.toEqual({ ok: true });

    expect(commitFile).toHaveBeenCalledTimes(1);
    const [files, message, passedTarget] = commitFile.mock.calls[0];
    expect(passedTarget).toBe(target);
    expect(files).toHaveLength(1);
    const [{ path, content }] = files;
    expect(path).toBe("content/notes/2026/01/05/dont-panic-v1-0.md");
    expect(content).toBe(formatOutput(data, false));
    expect(message).toBe("Don't panic: v1.0!");
  });

  it("hands the committed photos to onPhotos once the commit is made", async () => {
    const order = [];
    vi.spyOn(github, "commitFiles").mockImplementation(async () => void order.push("commit"));
    // A GIF is committed as is; stripped JPEGs are checked in routes/compose.test.js
    const gif = Buffer.from("GIF89a....");
    const onPhotos = vi.fn(() => order.push("photos"));

    await publishNote(
      { ...note, date: new Date(2026, 0, 5) },
      {},
      toml,
      [{ buffer: gif, alt: "Gif" }],
      {
        onPhotos,
      },
    );

    expect(order).toEqual(["commit", "photos"]);
    expect(onPhotos).toHaveBeenCalledWith([{ bytes: gif, type: "image/gif", alt: "Gif" }]);
  });

  it("doesn't call onPhotos when the commit fails", async () => {
    vi.spyOn(github, "commitFiles").mockRejectedValue(new Error("conflict"));
    const onPhotos = vi.fn();
    await expect(publishNote(note, {}, toml, [], { onPhotos })).rejects.toThrow("conflict");
    expect(onPhotos).not.toHaveBeenCalled();
  });

  it("uses the user's folder, format and draft setting", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const data = { ...note, date: new Date(2026, 0, 5, 9, 3) };

    await publishNote(data, {}, { contentDir: "blog/posts", frontMatter: "yaml", draft: true });

    const [{ path, content }] = commitFile.mock.calls[0][0];
    expect(path).toBe("blog/posts/2026/01/05/hello-world.md");
    expect(content).toBe(formatOutput(data, true, "yaml"));
  });

  it("names an untitled note from its first words and the time", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const data = { ...note, title: "", note: "Rain again today", date: new Date(2026, 0, 5, 9, 3) };

    await publishNote(data, {}, toml);

    const [[{ path, content }], message] = commitFile.mock.calls[0];
    expect(path).toBe("content/notes/2026/01/05/rain-again-today-090300.md");
    expect(content).not.toContain("title");
    expect(message).toBe("Add an untitled note");
  });

  it("names a note titled only 🙂 like an untitled one, photos too, and keeps the title", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const data = { ...note, title: "🙂", note: "", date: new Date(2026, 0, 5, 9, 3, 7) };
    const gif = Buffer.from("GIF89a....");

    await publishNote(data, {}, toml, [{ buffer: gif, alt: "Gif" }]);

    const [files, message] = commitFile.mock.calls[0];
    const [{ path, content }, photo] = files;
    expect(path).toBe("content/notes/2026/01/05/090307.md");
    expect(path.split("/")).not.toContain("");
    expect(path).not.toContain("/.md");
    expect(photo.path).toMatch(/\/090307-1\.gif$/);
    expect(content).toContain('title = "🙂"');
    expect(message).toBe("🙂");
  });

  it("names the file with the user's layout", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const data = { ...note, date: new Date(2026, 0, 5, 9, 3) };

    await publishNote(data, {}, { ...toml, contentDir: "posts", pathTemplate: "{slug}/index.md" });

    expect(commitFile.mock.calls[0][0][0].path).toBe("posts/hello-world/index.md");
  });

  it("writes a Jekyll draft as published: false in the content folder", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const data = { ...note, date: new Date(2026, 0, 5, 9, 3) };
    const jekyll = { generator: "jekyll", contentDir: "_posts", frontMatter: "yaml", draft: true };

    await publishNote(data, {}, { ...jekyll, pathTemplate: "{yyyy}-{mm}-{dd}-{slug}.md" });

    const [{ path, content }] = commitFile.mock.calls[0][0];
    expect(path).toBe("_posts/2026-01-05-hello-world.md");
    expect(content).toBe(formatOutput(data, true, "yaml", "jekyll"));
    expect(content).toContain("\npublished: false\n");
  });

  it("writes an Eleventy draft as draft: true only when the site leaves out drafts", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const eleventy = {
      generator: "eleventy",
      contentDir: "content/blog",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      draft: true,
    };

    await publishNote(note, {}, { ...eleventy, siteSkipsDrafts: true });
    await publishNote(note, {}, { ...eleventy, draft: false });

    expect(commitFile.mock.calls[0][0][0].content).toContain("\ndraft: true\n");
    expect(commitFile.mock.calls[1][0][0].content).not.toContain("draft");
  });

  it("writes the saved extra front matter", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const extraFrontMatter = [{ key: "layout", value: "post" }];
    await publishNote(note, {}, { ...toml, extraFrontMatter });
    const [{ content }] = commitFile.mock.calls[0][0];
    expect(content).toBe(formatOutput(note, false, "toml", undefined, extraFrontMatter));
    expect(content).toContain('  layout = "post"\n+++');
  });

  it("writes the saved date and tags key names", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    await publishNote(note, {}, { ...toml, dateKey: "pubDate", tagsKey: "none" });
    const [{ content }] = commitFile.mock.calls[0][0];
    expect(content).toContain('  pubDate = "2026-01-05T09:03:00.000Z"\n  draft = false\n');
    expect(content).not.toContain("tags");
  });

  it("writes the saved description key from the note's first sentence", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const first = { ...note, note: "First sentence. Second." };
    await publishNote(first, {}, { ...toml, descriptionKey: "summary" });
    const [{ content }] = commitFile.mock.calls[0][0];
    expect(content).toContain('  title = "Hello world"\n  summary = "First sentence."\n  date = ');
  });
});

describe("sampleNoteFile", () => {
  it("is the hero's note in the default layout and front matter", () => {
    const { path, content } = sampleNoteFile();
    expect(path).toBe("content/2026/05/12/squeaky-gate-fixed.md");
    const { fields, body } = frontMatter(content);
    expect(fields.title).toBe('"Squeaky gate fixed"');
    expect(fields.tags).toBe('["home","diy"]');
    expect(fields.draft).toBe("false");
    expect(body).toBe("Finally fixed the squeaky gate. Two screws and a bit of oil.\n");
    expect(content).toBe(`+++
  title = "Squeaky gate fixed"
  date = "${new Date(2026, 4, 12, 9, 30).toISOString()}"
  tags = ["home","diy"]
  draft = false
+++
Finally fixed the squeaky gate. Two screws and a bit of oil.
`);
  });

  it("is what publishNote commits for that note with the default settings", async () => {
    const commitFile = vi.spyOn(github, "commitFiles").mockResolvedValue({});
    const data = {
      title: "Squeaky gate fixed",
      note: "Finally fixed the squeaky gate. Two screws and a bit of oil.",
      tags: "home diy",
      date: new Date(2026, 4, 12, 9, 30),
    };
    await publishNote(data, {}, publishingSettings(null, {}));
    expect(commitFile.mock.calls[0][0]).toEqual([sampleNoteFile()]);
    commitFile.mockRestore();
  });

  // The README shows the sample as it is written on a UTC server, such as Cloud Run
  it("is the file the README shows", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const section = readme.split("## It's just a Markdown file")[1].split("\n## ")[0];
    const block = section.match(/\n```toml\n([\s\S]*?)```\n/)[1];
    const timeZone = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      const { path, content } = sampleNoteFile();
      expect(block).toBe(content);
      expect(section).toContain(`\`${path}\`:\n`);
    } finally {
      if (timeZone === undefined) delete process.env.TZ;
      else process.env.TZ = timeZone;
    }
  });
});
