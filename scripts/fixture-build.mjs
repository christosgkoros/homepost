#!/usr/bin/env node
// Builds a real starter site for one generator from the notes Homepost writes, and checks the
// pages: every published note has one, no draft does, and photos are copied.
//
//   node scripts/fixture-build.mjs <generator> [work folder]
//
// Starters are the small sites in fixtures/sites/ or a pinned commit of a public starter
// (STARTERS). Notes go through util/hugo.js publishNote with each generator's defaults, with
// commitFiles replaced by writing into the site. The generator itself must be on PATH (hugo,
// zola, bundle) or comes from the starter's own package.json (Eleventy, Hexo, Astro).
// .github/workflows/fixture-build.yml runs it for each generator.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const github = require("../util/github");
const { publishNote } = require("../util/hugo");
const { GENERATOR_DEFAULTS, publishingSettings, supportsDrafts } = require("../util/publishing");
const { checkPosts, missingKeys, requiredKeys, schemaSettings } = require("../util/postCheck");
const { loadContentSchema } = require("../util/contentSchema");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Public starters, pinned to a commit. dir is the starter's folder inside the repository.
export const STARTERS = {
  eleventy: { repo: "11ty/eleventy-base-blog", commit: "8c6a4447437df8690ba194341a4d8ce056b8656e" },
  hexo: { repo: "hexojs/hexo-starter", commit: "c92a4154cd5a30e5d33b09f7e5fb629ced6100d5" },
  astro: {
    repo: "withastro/astro",
    commit: "828cedfc8053dff8adc671cd2b62734de5cfa228",
    dir: "examples/blog",
  },
};

// How each starter is built, and where it writes the site
const BUILDS = {
  hugo: { out: "public", steps: [["hugo", ["--quiet"]]] },
  jekyll: {
    out: "_site",
    steps: [
      ["bundle", ["install", "--quiet"]],
      ["bundle", ["exec", "jekyll", "build", "--quiet"]],
    ],
  },
  eleventy: {
    out: "_site",
    steps: [
      ["npm", ["ci", "--no-audit", "--no-fund"]],
      ["npx", ["@11ty/eleventy", "--quiet"]],
    ],
  },
  hexo: {
    out: "public",
    steps: [
      ["npm", ["install", "--no-audit", "--no-fund"]],
      ["npx", ["hexo", "generate"]],
    ],
  },
  zola: { out: "public", steps: [["zola", ["build"]]] },
  astro: {
    out: "dist",
    steps: [
      ["npm", ["install", "--no-audit", "--no-fund"]],
      ["npx", ["astro", "build"]],
    ],
  },
};
export const FIXTURE_GENERATORS = Object.keys(BUILDS);

// A 2×2 PNG, so image pipelines (Eleventy's, Astro's) get a real image
export function samplePng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const row = Buffer.from([0, 200, 60, 40, 30, 120, 200]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat([row, row]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// The notes every fixture gets: titled with a photo, untitled, tags with quotes and emoji, and a
// draft (only where the generator offers drafts)
export function fixtureNotes() {
  const at = (day) => new Date(Date.UTC(2026, 4, day, 12, 0));
  return [
    {
      name: "titled with a photo",
      data: {
        title: "Squeaky gate fixed",
        note: "Finally fixed the squeaky gate. Two screws and a bit of oil.",
        tags: "home diy",
        date: at(10),
      },
      images: [{ buffer: samplePng(), alt: "The gate" }],
    },
    {
      name: "untitled",
      data: { title: "", note: "The light at seven was lovely today.", tags: "", date: at(11) },
    },
    {
      name: "tags with quotes and emoji",
      data: {
        title: 'She said "hi" 🎉',
        note: "A note with quotes, a backslash \\ and an emoji 🎉 in it.",
        tags: '"quoted" café 🎉party it\'s',
        date: at(12),
      },
    },
    {
      name: "draft",
      draft: true,
      data: { title: "Not ready yet", note: "This one stays a draft.", tags: "wip", date: at(13) },
    },
  ];
}

// The settings a user of this starter has after setup, which saves the generator's defaults.
// Eleventy's base blog leaves out draft: true pages, so it offers drafts.
export function settingsFor(generator) {
  const siteSkipsDrafts = generator === "eleventy";
  return publishingSettings({ generator, siteSkipsDrafts, ...GENERATOR_DEFAULTS[generator] }, {});
}

// The page a generator makes for a note file, relative to its output folder
export function pageFor(generator, path, date) {
  const [yyyy, mm, dd] = [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ];
  const { contentDir } = settingsFor(generator);
  const rest = path.slice(contentDir.length + 1).replace(/(\/index)?\.md$/, "");
  switch (generator) {
    case "jekyll": // permalink: date, and posts have no categories
      return `${yyyy}/${mm}/${dd}/${basename(rest).replace(/^\d{4}-\d{2}-\d{2}-/, "")}.html`;
    case "hexo": // permalink: :year/:month/:day/:title/
      return `${yyyy}/${mm}/${dd}/${rest}/index.html`;
    case "eleventy":
    case "zola":
    case "astro":
      return `blog/${rest}/index.html`;
    default:
      return `${rest}/index.html`;
  }
}

// A util/githubApp.js repoReader over a local folder, for util/postCheck.js checkPosts
export function folderReader(siteDir) {
  const walk = (dir) =>
    readdirSync(join(siteDir, dir), { withFileTypes: true }).flatMap((entry) => {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path);
      return /\.(md|markdown)$/i.test(entry.name) ? [path] : [];
    });
  return {
    async listMarkdown(dir) {
      return existsSync(join(siteDir, dir)) ? walk(dir.replace(/\/+$/, "")) : [];
    },
    async readFile(path) {
      const file = join(siteDir, path);
      if (!existsSync(file)) throw Object.assign(new Error("Not Found"), { status: 404 });
      return statSync(file).isFile() ? readFileSync(file, "utf8") : null;
    },
  };
}

// What setup does before the first note: it reads the site's content schema, if it has one,
// into the settings, then saves the keys the site requires (from the schema, or else from the
// keys every existing post has). Returns the settings and those required keys.
export async function setUp(generator, siteDir) {
  const reader = folderReader(siteDir);
  let settings = settingsFor(generator);
  const config = await loadContentSchema(reader, settings.contentDir);
  if (config?.schema) {
    // eslint-disable-next-line no-unused-vars
    const { fromSchema, ...fromConfig } = schemaSettings(config.schema);
    settings = { ...settings, ...fromConfig };
  }
  return { settings, required: requiredKeys(await checkPosts(reader, settings)) };
}

// Writes the notes into siteDir as publishNote commits them. Returns what to look for after the
// build, relative to the output folder: each note's page (and whether it should be there), and
// each photo where its URL says it is served.
export async function writeNotes(generator, siteDir) {
  const commitFiles = github.commitFiles;
  const commits = [];
  github.commitFiles = async (files) => {
    for (const { path, content } of files) {
      mkdirSync(dirname(join(siteDir, path)), { recursive: true });
      writeFileSync(join(siteDir, path), content);
    }
    commits.push(files.map((file) => file.path));
    return {};
  };
  const { settings, required } = await setUp(generator, siteDir);
  const pages = [];
  const photos = [];
  const refused = [];
  try {
    for (const note of fixtureNotes()) {
      if (note.draft && !supportsDrafts(generator, settings.siteSkipsDrafts)) continue;
      // As the composer does: a note missing a key the site requires is not published at all
      const missing = missingKeys(required, settings, { ...note.data, draft: Boolean(note.draft) });
      if (missing.length) {
        refused.push({ name: note.name, missing });
        continue;
      }
      const target = { repo: "fixture/site", token: "", author: null };
      await publishNote(
        note.data,
        target,
        { ...settings, draft: Boolean(note.draft) },
        note.images,
      );
      // The note comes first in the commit, then its photos
      const [notePath, ...photoPaths] = commits.at(-1);
      pages.push({
        name: note.name,
        page: pageFor(generator, notePath, note.data.date),
        published: !note.draft,
      });
      const served = settings.imageUrl.replace(/^\/+/, "");
      photos.push(...photoPaths.map((path) => served + path.slice(settings.imageDir.length)));
    }
  } finally {
    github.commitFiles = commitFiles;
  }
  return { pages, photos, refused };
}

// The site's folder, ready for notes: a copy of fixtures/sites/<generator>, or the pinned
// starter's commit, fetched alone
function prepare(generator, work) {
  const site = join(work, "site");
  const starter = STARTERS[generator];
  if (!starter) {
    cpSync(join(ROOT, "fixtures/sites", generator), site, { recursive: true });
    return site;
  }
  const repo = join(work, "repo");
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "inherit" });
  mkdirSync(repo, { recursive: true });
  git("init", "--quiet");
  git("remote", "add", "origin", `https://github.com/${starter.repo}.git`);
  if (starter.dir) git("sparse-checkout", "set", starter.dir);
  git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", starter.commit);
  git("checkout", "--quiet", "FETCH_HEAD");
  return starter.dir ? join(repo, starter.dir) : repo;
}

// What's wrong with the built site, or nothing
export function problems({ pages, photos }, exists) {
  const found = [];
  for (const { name, page, published } of pages) {
    if (published && !exists(page)) found.push(`The ${name} note has no page at ${page}`);
    if (!published && exists(page)) found.push(`The ${name} note was published at ${page}`);
  }
  for (const photo of photos) {
    if (!exists(photo)) found.push(`The photo ${photo} is missing`);
  }
  return found;
}

async function main([generator, work = mkdtempSync(join(tmpdir(), `fixture-${generator}-`))]) {
  if (!FIXTURE_GENERATORS.includes(generator)) {
    console.error(
      `Usage: node scripts/fixture-build.mjs <${FIXTURE_GENERATORS.join("|")}> [folder]`,
    );
    return 2;
  }
  if (!GENERATOR_DEFAULTS[generator]) {
    // Until Homepost has the preset there is nothing to write; the annotation keeps it visible
    console.log(`::warning::Homepost has no ${generator} preset yet, so its fixture was skipped`);
    return 0;
  }
  // Date folders and the dates in generators' URLs follow the time zone: keep them the same
  process.env.TZ = "UTC";
  const site = prepare(generator, work);
  const expected = await writeNotes(generator, site);
  for (const { name, missing } of expected.refused) {
    console.log(`Homepost refuses the ${name} note here: it would miss ${missing.join(", ")}`);
  }
  if (!expected.pages.some((p) => p.published)) {
    console.error("Homepost would publish none of the notes, so there is nothing to check");
    return 1;
  }
  const { out, steps } = BUILDS[generator];
  for (const [command, args] of steps) {
    console.log(`$ ${command} ${args.join(" ")}`);
    execFileSync(command, args, { cwd: site, stdio: "inherit", env: process.env });
  }
  const found = problems(expected, (path) => existsSync(join(site, out, path)));
  for (const problem of found) console.error(problem);
  if (found.length) return 1;
  console.log(
    `${generator}: ${expected.pages.length} notes and ${expected.photos.length} photo checked in ${site}`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
