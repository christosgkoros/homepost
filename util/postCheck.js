const { DATE_KEYS, TAGS_KEYS, DESCRIPTION_KEYS, supportsDrafts } = require("./publishing");

// "Check against my posts" on /settings: the front matter keys every existing post has, and the
// ones Homepost won't write, for sites whose build fails when a post misses a key (Astro's content
// collections, for one). Only key names are read, never values, and nothing is kept.

const SAMPLE_SIZE = 5;
const MARKDOWN = /\.(md|markdown)$/i;
// A date in the path: yyyy/mm/dd/ folders, or a yyyy-mm-dd- file name prefix
const DATE_FOLDERS = /(?:^|\/)(\d{4})\/(\d{2})\/(\d{2})\//;
const DATE_PREFIX = /(?:^|\/)(\d{4})-(\d{2})-(\d{2})-[^/]*$/;

function pathDate(path) {
  const match = DATE_FOLDERS.exec(path) || DATE_PREFIX.exec(path);
  return match ? match.slice(1).join("-") : null;
}

// Up to 5 posts below contentDir: Markdown files other than _index.md (Hugo's section pages),
// the newest dates first when the path has one, then the last in name order
function samplePosts(paths, contentDir = "", size = SAMPLE_SIZE) {
  const dir = String(contentDir).replace(/\/+$/, "");
  const prefix = dir ? `${dir}/` : "";
  const posts = paths.filter(
    (path) =>
      path.startsWith(prefix) &&
      MARKDOWN.test(path) &&
      path.split("/").pop().toLowerCase() !== "_index.md",
  );
  const byNewest = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  const dated = posts
    .filter(pathDate)
    .sort((a, b) => byNewest(pathDate(a), pathDate(b)) || byNewest(a, b));
  const undated = posts.filter((path) => !pathDate(path)).sort(byNewest);
  return [...dated, ...undated].slice(0, size);
}

const YAML_KEY = /^([A-Za-z_][\w-]*)\s*:/;
const TOML_KEY = /^\s*([A-Za-z0-9_-]+)\s*=/;
const TOML_TABLE = /^\s*\[\[?\s*([A-Za-z0-9_-]+)/;

// The top-level key names of a post's front matter, in order: YAML between --- lines (key: at
// column 0) or TOML between +++ lines (key = before the first [table], plus the table names).
// Without front matter, or without its closing line, there are none.
function frontMatterKeys(text) {
  const lines = String(text)
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  const fence = lines[0]?.trimEnd();
  if (fence !== "---" && fence !== "+++") return [];
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === fence);
  if (end === -1) return [];
  const keys = [];
  let inTable = false;
  for (const line of lines.slice(1, end)) {
    let key;
    if (fence === "---") {
      key = YAML_KEY.exec(line)?.[1];
    } else {
      const table = TOML_TABLE.exec(line);
      if (table) {
        inTable = true;
        key = table[1];
      } else if (!inTable) {
        key = TOML_KEY.exec(line)?.[1];
      }
    }
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

// The keys a note gets with these settings (util/publishing.js publishingSettings, see
// util/hugo.js formatOutput). A titled note's title counts; Jekyll's published: false is written
// on drafts only, so it doesn't.
function keysHomepostWrites(settings) {
  const { generator, siteSkipsDrafts, dateKey, tagsKey, descriptionKey } = settings;
  const draftEveryNote = generator === "hugo" || (generator === "eleventy" && siteSkipsDrafts);
  return [
    "title",
    dateKey || "date",
    ...(tagsKey === "none" ? [] : [tagsKey || "tags"]),
    ...(descriptionKey ? [descriptionKey] : []),
    ...(draftEveryNote ? ["draft"] : []),
    ...(settings.extraFrontMatter || []).map(({ key }) => key),
  ];
}

// What to do about a key every post has but Homepost won't write
function hint(key, settings) {
  if (DATE_KEYS.includes(key)) return `Choose ${key} as the date key.`;
  if (TAGS_KEYS.includes(key)) return `Choose ${key} as the tags key.`;
  if (DESCRIPTION_KEYS.includes(key)) {
    return `Choose ${key} as the description, taken from the note's first sentence.`;
  }
  if (key === "draft" || key === "published") {
    return supportsDrafts(settings.generator, settings.siteSkipsDrafts)
      ? "Homepost writes it on drafts only."
      : "Homepost doesn't write it on this site; most sites treat a post without it as published.";
  }
  return "Add it as extra front matter, such as " + key + ": value.";
}

// texts are the sampled posts' contents. Returns { sampled, common, written, missing }: the keys
// every sample has, split into those Homepost writes and [{ key, hint }] for the rest.
function comparePosts(texts, settings) {
  const keySets = texts.map(frontMatterKeys);
  const common = keySets.length
    ? keySets[0].filter((key) => keySets.every((keys) => keys.includes(key)))
    : [];
  const writes = keysHomepostWrites(settings);
  return {
    sampled: texts.length,
    common,
    written: common.filter((key) => writes.includes(key)),
    missing: common
      .filter((key) => !writes.includes(key))
      .map((key) => ({ key, hint: hint(key, settings) })),
  };
}

// Reads up to 5 posts below the content folder with a util/githubApp.js repoReader and compares
// them. Files that aren't readable text (over 64 KB) are left out.
async function checkPosts(reader, settings) {
  const paths = samplePosts(await reader.listMarkdown(settings.contentDir), settings.contentDir);
  const texts = (await Promise.all(paths.map((path) => reader.readFile(path)))).filter(
    (text) => typeof text === "string",
  );
  return comparePosts(texts, settings);
}

module.exports = { samplePosts, frontMatterKeys, keysHomepostWrites, comparePosts, checkPosts };
