import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { readContentSchema, loadContentSchema, SCHEMA_PATHS } = require("./contentSchema");

// withastro/astro examples/blog/src/content.config.ts
const ASTRO_BLOG = `import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const blog = defineCollection({
	// Load Markdown and MDX files in the \`src/content/blog/\` directory.
	loader: glob({ base: './src/content/blog', pattern: '**/*.{md,mdx}' }),
	// Type-check frontmatter using a schema
	schema: ({ image }) =>
		z.object({
			title: z.string(),
			description: z.string(),
			// Transform string to Date object
			pubDate: z.coerce.date(),
			updatedDate: z.coerce.date().optional(),
			heroImage: image().optional(),
		}),
});

export const collections = { blog };
`;

const collection = (fields, name = "blog") => `import { defineCollection, z } from "astro:content";
const ${name} = defineCollection({ schema: z.object({ ${fields} }) });
export const collections = { ${name} };`;

const keysOf = (source, dir = "src/content/blog") => readContentSchema(source, dir)?.keys;

describe("readContentSchema", () => {
  it("reads Astro's blog example", () => {
    expect(readContentSchema(ASTRO_BLOG, "src/content/blog")).toEqual({
      collection: "blog",
      keys: [
        { key: "title", required: true, type: "string" },
        { key: "description", required: true, type: "string" },
        { key: "pubDate", required: true, type: "date" },
        { key: "updatedDate", required: false, type: "date" },
        { key: "heroImage", required: false, type: "image" },
      ],
    });
  });

  it("knows every way of marking a key optional", () => {
    const keys = keysOf(
      collection(`
        a: z.string().optional(),
        b: z.optional(z.string()),
        c: z.string().nullish(),
        d: z.string().default("x"),
        e: z.string().catch("y"),
        f: z.string().nullable(),
        g: z.nullable(z.string()),
        h: z.string().min(1).describe("kept"),`),
    );
    expect(keys.map(({ key, required }) => [key, required])).toEqual([
      ["a", false],
      ["b", false],
      ["c", false],
      ["d", false],
      ["e", false],
      ["f", true],
      ["g", true],
      ["h", true],
    ]);
  });

  it("names each type, and an enum's values", () => {
    const keys = keysOf(
      collection(`
        title: z.string().url(),
        date: z.date(),
        coerced: z.coerce.date(),
        draft: z.boolean(),
        order: z.number().int(),
        tags: z.array(z.string()),
        topics: z.string().array().default([]),
        numbers: z.array(z.number()),
        status: z.enum(["draft", 'live']),
        meta: z.object({ a: z.string() }),
        any: z.any(),`),
    );
    expect(Object.fromEntries(keys.map(({ key, type }) => [key, type]))).toEqual({
      title: "string",
      date: "date",
      coerced: "date",
      draft: "boolean",
      order: "number",
      tags: "stringList",
      topics: "stringList",
      numbers: "unknown",
      status: "enum",
      meta: "unknown",
      any: "unknown",
    });
    expect(keys.find(({ key }) => key === "status").values).toEqual(["draft", "live"]);
  });

  it("picks a collection by its glob base, or else by its name", () => {
    const source = `import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";
const posts = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "src/data/writing/" }),
  schema: z.object({ fromGlob: z.string() }),
});
export const collections = {
  posts,
  notes: defineCollection({ schema: z.object({ fromName: z.string() }) }),
};`;
    expect(readContentSchema(source, "src/data/writing")).toEqual({
      collection: "posts",
      keys: [{ key: "fromGlob", required: true, type: "string" }],
    });
    expect(readContentSchema(source, "./src/content/notes/")).toEqual({
      collection: "notes",
      keys: [{ key: "fromName", required: true, type: "string" }],
    });
    expect(readContentSchema(source, "src/content/blog")).toBeNull();
  });

  it("names a collection by its key in collections", () => {
    const source = `const blogCollection = defineCollection({ schema: z.object({ a: z.string() }) });
export const collections = { blog: blogCollection };`;
    expect(readContentSchema(source, "src/content/blog")?.collection).toBe("blog");
  });

  it("isn't fooled by comments, strings, templates and regular expressions", () => {
    const keys = keysOf(
      collection(`
        // title: z.object({ (
        /* draft: z.boolean() ] } */
        title: z.string().regex(/^[^)}\\]]+$/).describe("z.object({ ) ]"),
        slug: z.string().default(\`a \${"}"} z.object( { b\`),
        note: z.string().describe('it\\'s (fine'),`),
    );
    expect(keys.map(({ key }) => key)).toEqual(["title", "slug", "note"]);
  });

  it.each([
    [
      "a schema from a variable",
      "const s = z.object({ a: z.string() });\n" + collection("").replace("z.object({  })", "s"),
    ],
    [
      "an imported schema",
      'import { s } from "./s";\nconst blog = defineCollection({ schema: s });',
    ],
    ["extend", collection("a: z.string()").replace("}) });", "}).extend({ b: z.string() }) });")],
    ["merge", collection("a: z.string()").replace("}) });", "}).merge(other) });")],
    ["a spread", collection("...base, a: z.string()")],
    ["a reference()", collection('author: reference("authors")')],
    ["a key from a variable", collection("a: shared")],
    ["a block body", "const blog = defineCollection({ schema: () => { return z.object({}); } });"],
    ["no schema", "const blog = defineCollection({ loader: glob({ base: 'x' }) });"],
    ["an empty file", ""],
    ["an unclosed comment", collection("a: z.string()") + "/*"],
    ["unpaired brackets", collection("a: z.string(")],
  ])("gives null for %s", (_, source) => {
    expect(readContentSchema(source, "src/content/blog")).toBeNull();
  });

  // Repeated to fill the 64 KiB limit
  const fill = (unit) => unit.repeat(Math.floor((64 * 1024) / unit.length));

  it.each([
    ["template literals", fill("`${")],
    ["braces", fill("{")],
    ["parentheses", fill("(")],
    ["z.object calls", fill("z.object({ a: ")],
    [
      "balanced z.optional calls",
      collection(`a: ${"z.optional(".repeat(5000)}z.string()${")".repeat(5000)}`),
    ],
    [
      "balanced templates",
      collection(`a: z.string().default(${"`${".repeat(5000)}1${"}`".repeat(5000)})`),
    ],
  ])("gives null quickly for deeply nested %s", (_, source) => {
    const started = performance.now();
    expect(readContentSchema(source, "src/content/blog")).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("still reads modest nesting", () => {
    const keys = keysOf(
      collection(`
        a: ${"z.optional(".repeat(10)}z.string()${")".repeat(10)},
        b: z.string().default(\`\${\`\${\`\${"x"}\`}\`}\`),`),
    );
    expect(keys).toEqual([
      { key: "a", required: false, type: "string" },
      { key: "b", required: false, type: "string" },
    ]);
  });

  it("gives null for a file over 64 KB", () => {
    const source = collection("a: z.string()") + "\n// " + "x".repeat(64 * 1024);
    expect(readContentSchema(source, "src/content/blog")).toBeNull();
  });
});

describe("loadContentSchema", () => {
  const notFound = () => Object.assign(new Error("404"), { status: 404 });

  it("reads the first config file there is, skipping missing ones", async () => {
    const read = [];
    const reader = {
      readFile: async (path) => {
        read.push(path);
        if (path === "src/content/config.ts") return ASTRO_BLOG;
        throw notFound();
      },
    };
    const result = await loadContentSchema(reader, "src/content/blog");
    expect(read).toEqual(SCHEMA_PATHS.slice(0, 5));
    expect(result.path).toBe("src/content/config.ts");
    expect(result.schema.collection).toBe("blog");
  });

  it("gives null when there's no config file, and a null schema when it can't be read", async () => {
    expect(await loadContentSchema({ readFile: async () => null }, "src/content/blog")).toBeNull();
    const reader = { readFile: async () => "export const collections = shared;" };
    expect(await loadContentSchema(reader, "src/content/blog")).toEqual({
      path: "src/content.config.ts",
      schema: null,
    });
  });

  it("passes on GitHub failures other than a missing file", async () => {
    const reader = {
      readFile: async () => {
        throw Object.assign(new Error("500"), { status: 500 });
      },
    };
    await expect(loadContentSchema(reader, "src/content/blog")).rejects.toThrow("500");
  });
});
