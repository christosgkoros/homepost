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

  it.each(["toml", "yaml"])("writes no draft or published key for Other (%s)", (format) => {
    for (const isDraft of [true, false]) {
      const output = formatOutput(note, isDraft, format, "other");
      expect(output).not.toContain("draft");
      expect(output).not.toContain("published");
      expect(output).toContain("tags");
    }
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
});
