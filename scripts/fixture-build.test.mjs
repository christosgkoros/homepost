import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FIXTURE_GENERATORS,
  STARTERS,
  pageFor,
  problems,
  samplePng,
  settingsFor,
  setUp,
  writeNotes,
} from "./fixture-build.mjs";

const require = createRequire(import.meta.url);
const { detectImageType } = require("../util/images");
const { GENERATOR_DEFAULTS } = require("../util/publishing");

const dirs = [];
const tempSite = () => {
  const dir = mkdtempSync(join(tmpdir(), "fixture-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("fixture-build", () => {
  it("covers every generator with a preset, and pins each public starter to a commit", () => {
    const presets = Object.keys(GENERATOR_DEFAULTS).filter((g) => g !== "other");
    expect(FIXTURE_GENERATORS).toEqual(expect.arrayContaining(presets));
    for (const { commit } of Object.values(STARTERS)) expect(commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("makes a PNG that Homepost accepts", () => {
    expect(detectImageType(samplePng())).toBe("png");
  });

  it("writes Hugo's notes, photo and draft where publishNote commits them", async () => {
    const site = tempSite();
    const { pages, photos } = await writeNotes("hugo", site);
    expect(pages).toEqual([
      {
        name: "titled with a photo",
        page: "2026/05/10/squeaky-gate-fixed/index.html",
        published: true,
      },
      expect.objectContaining({ name: "untitled", published: true }),
      {
        name: "tags with quotes and emoji",
        page: "2026/05/12/she-said-hi/index.html",
        published: true,
      },
      { name: "draft", page: "2026/05/13/not-ready-yet/index.html", published: false },
    ]);
    expect(photos).toEqual(["images/2026/05/10/squeaky-gate-fixed-1.png"]);
    expect(existsSync(join(site, "static/images/2026/05/10/squeaky-gate-fixed-1.png"))).toBe(true);
    const draft = readFileSync(join(site, "content/2026/05/13/not-ready-yet.md"), "utf8");
    expect(draft).toContain("draft = true");
  });

  it("writes Jekyll's default layout and keeps drafts unpublished", async () => {
    const site = tempSite();
    const { pages, photos } = await writeNotes("jekyll", site);
    expect(pages[0].page).toBe("2026/05/10/squeaky-gate-fixed.html");
    expect(photos).toEqual(["assets/images/2026/05/10/squeaky-gate-fixed-1.png"]);
    const draft = readFileSync(join(site, "_posts/2026-05-13-not-ready-yet.md"), "utf8");
    expect(draft).toContain('layout: "post"');
    expect(draft).toContain("published: false");
  });

  it("gives Eleventy drafts, since the base blog leaves them out", async () => {
    expect(settingsFor("eleventy").siteSkipsDrafts).toBe(true);
    const { pages } = await writeNotes("eleventy", tempSite());
    expect(pages.at(-1)).toEqual({
      name: "draft",
      page: "blog/not-ready-yet/index.html",
      published: false,
    });
  });

  it("puts Hexo's and Zola's pages where their permalinks do", () => {
    const date = new Date(Date.UTC(2026, 4, 10, 12));
    expect(pageFor("hexo", "source/_posts/a-note.md", date)).toBe("2026/05/10/a-note/index.html");
    expect(pageFor("zola", "content/blog/a-note.md", date)).toBe("blog/a-note/index.html");
  });

  it("reports missing pages, published drafts and missing photos", () => {
    const expected = {
      pages: [
        { name: "titled", page: "a/index.html", published: true },
        { name: "draft", page: "b/index.html", published: false },
      ],
      photos: ["images/p.png"],
    };
    expect(
      problems(expected, (path) => path === "a/index.html" || path === "images/p.png"),
    ).toEqual([]);
    expect(problems(expected, (path) => path === "b/index.html")).toEqual([
      "The titled note has no page at a/index.html",
      "The draft note was published at b/index.html",
      "The photo images/p.png is missing",
    ]);
  });

  it("refuses notes that miss a key the site's schema requires, as the composer does", async () => {
    // withastro/astro examples/blog src/content.config.ts, at the pinned commit
    const site = tempSite();
    mkdirSync(join(site, "src"), { recursive: true });
    writeFileSync(
      join(site, "src/content.config.ts"),
      `import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
const blog = defineCollection({
  loader: glob({ base: './src/content/blog', pattern: '**/*.{md,mdx}' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      description: z.string(),
      pubDate: z.coerce.date(),
      updatedDate: z.coerce.date().optional(),
      heroImage: z.optional(image()),
    }),
});
export const collections = { blog };
`,
    );
    const { settings, required } = await setUp("astro", site);
    expect(settings).toMatchObject({ dateKey: "pubDate", descriptionKey: "description" });
    expect(required.source).toBe("schema");
    const { pages, refused } = await writeNotes("astro", site);
    expect(refused).toEqual([{ name: "untitled", missing: ["title"] }]);
    expect(pages.map((p) => p.page)).toEqual([
      "blog/squeaky-gate-fixed/index.html",
      "blog/she-said-hi/index.html",
    ]);
    const note = readFileSync(join(site, "src/content/blog/she-said-hi.md"), "utf8");
    expect(note).toContain("pubDate:");
    expect(note).toContain("description:");
  });
});
