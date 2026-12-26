const {
  DATE_KEYS,
  TAGS_KEYS,
  DESCRIPTION_KEYS,
  FIELD_KEY,
  supportsDrafts,
} = require("./publishing");
const { loadContentSchema } = require("./contentSchema");
const { formatTags } = require("./formatting");

// "Check against my posts" on /settings: the front matter keys every existing post has, and the
// ones Homepost won't write, for sites whose build fails when a post misses a key (Astro's content
// collections, for one). Only key names are read, never values. Only the required key names (and
// the schema's types) are kept, so a publish that misses one can be stopped (missingKeys).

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
// util/hugo.js formatOutput), as a Map of key to { type, value? } in the content schema's terms
// (util/contentSchema.js). A titled note's title counts; Jekyll's published: false is written on
// drafts only, so it doesn't.
function fieldsHomepostWrites(settings) {
  const { generator, siteSkipsDrafts, dateKey, tagsKey, descriptionKey } = settings;
  const draftEveryNote = generator === "hugo" || (generator === "eleventy" && siteSkipsDrafts);
  /** @type {Map<string, { type: string, value?: unknown }>} */
  const fields = new Map([["title", { type: "string" }]]);
  fields.set(dateKey || "date", { type: "date" });
  if (tagsKey !== "none") fields.set(tagsKey || "tags", { type: "stringList" });
  if (descriptionKey) fields.set(descriptionKey, { type: "string" });
  if (draftEveryNote) fields.set("draft", { type: "boolean" });
  for (const { key, value } of settings.extraFrontMatter || []) {
    const type =
      typeof value === "boolean" ? "boolean" : Array.isArray(value) ? "stringList" : "string";
    fields.set(key, { type, value });
  }
  return fields;
}

function keysHomepostWrites(settings) {
  return [...fieldsHomepostWrites(settings).keys()];
}

// What to do about a key every post has but Homepost won't write
function hint(key, settings) {
  if (DATE_KEYS.includes(key)) return `Choose ${key} as the date key.`;
  if (TAGS_KEYS.includes(key)) return `Choose ${key} as the tags key.`;
  if (DESCRIPTION_KEYS.includes(key)) {
    return `Choose ${key} as the description, taken from the first sentence of each post.`;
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

const TYPE_NAMES = {
  string: "text",
  date: "a date",
  boolean: "true or false",
  number: "a number",
  stringList: "a list of text",
  image: "an image",
  enum: "one of a fixed set",
  unknown: "a value",
};

// Whether what Homepost writes fits a schema key's type. An image is a path, so text fits it; an
// enum needs one of its values; a type the reader couldn't name gets the benefit of the doubt.
function fits(field, written) {
  if (field.type === "unknown") return true;
  if (field.type === "enum") {
    return typeof written.value === "string" && field.values.includes(written.value);
  }
  if (field.type === "image") return written.type === "string";
  return field.type === written.type;
}

// What to do about a required schema key Homepost doesn't write
function schemaHint(field, settings) {
  if (field.type === "enum") {
    return `Add it as extra front matter with one of: ${field.values.join(", ")}.`;
  }
  if (field.type === "date" && !DATE_KEYS.includes(field.key)) {
    return "Homepost can't write a date under this name; mark it .optional() in the schema.";
  }
  if (field.type === "image") {
    return "Homepost can't add an image to every post; mark it .optional() in the schema.";
  }
  return hint(field.key, settings);
}

// schema is util/contentSchema.js readContentSchema's result. Returns { source: "schema",
// collection, required: [{ key, type, written, fits }], unfilled: [{ key, hint }], mismatched:
// [{ key, expected, writes }] }: every required key, whether Homepost writes it and with a fitting type,
// the required keys it doesn't write, and the keys (required or not) it writes with another type.
function compareSchema(schema, settings) {
  const writes = fieldsHomepostWrites(settings);
  const required = [];
  const unfilled = [];
  const mismatched = [];
  for (const field of schema.keys) {
    const written = writes.get(field.key);
    const fitting = Boolean(written) && fits(field, written);
    if (written && !fitting) {
      const expected =
        field.type === "enum" ? `one of ${field.values.join(", ")}` : TYPE_NAMES[field.type];
      mismatched.push({ key: field.key, expected, writes: TYPE_NAMES[written.type] });
    }
    if (!field.required) continue;
    required.push({ key: field.key, type: field.type, written: Boolean(written), fits: fitting });
    if (!written) unfilled.push({ key: field.key, hint: schemaHint(field, settings) });
  }
  return { source: "schema", collection: schema.collection, required, unfilled, mismatched };
}

// The Astro settings a content schema (util/contentSchema.js readContentSchema) calls for: the
// schema's date key among DATE_KEYS, its description, summary or excerpt string, its tags list
// among TAGS_KEYS and its first image key, such as heroImage. A date or tags key it doesn't have
// is left out (the defaults stay; zod drops unknown keys, so tags are written anyway); a
// description it doesn't have is null. fromSchema names the keys found, for setup to show.
function schemaSettings(schema) {
  const keys = schema?.keys || [];
  const find = (type, names) => keys.find((f) => f.type === type && names.includes(f.key))?.key;
  const dateKey = find("date", DATE_KEYS);
  const tagsKey = find("stringList", TAGS_KEYS);
  const descriptionKey = find("string", DESCRIPTION_KEYS) || null;
  const imageKey = keys.find((f) => f.type === "image" && FIELD_KEY.test(f.key))?.key || null;
  return {
    ...(dateKey ? { dateKey } : {}),
    ...(tagsKey ? { tagsKey } : {}),
    descriptionKey,
    imageKey,
    fromSchema: [dateKey, descriptionKey, tagsKey, imageKey].filter(Boolean),
  };
}

// Checks the settings against the site's content schema when it has one that can be read (Astro's
// src/content.config.ts), or else against up to 5 posts below the content folder, both read with
// a util/githubApp.js repoReader. Posts that aren't readable text (over 64 KB) are left out.
async function checkPosts(reader, settings) {
  const config = await loadContentSchema(reader, settings.contentDir);
  if (config?.schema) {
    const { imageKey } = schemaSettings(config.schema);
    return {
      ...compareSchema(config.schema, settings),
      schemaPath: config.path,
      ...(imageKey ? { imageKey } : {}),
    };
  }
  const paths = samplePosts(await reader.listMarkdown(settings.contentDir), settings.contentDir);
  const texts = (await Promise.all(paths.map((path) => reader.readFile(path)))).filter(
    (text) => typeof text === "string",
  );
  return { source: "posts", ...comparePosts(texts, settings) };
}

// What a publish must write, from checkPosts' result, as saved in settings.required_keys: the
// schema's required keys with their types, or the keys every sampled post has. null when there
// are none (an error, nothing sampled, nothing required or shared).
function requiredKeys(result) {
  if (!result || result.error) return null;
  const keys =
    result.source === "schema"
      ? result.required.map(({ key, type }) => ({ key, type }))
      : (result.common || []).map((key) => ({ key }));
  return keys.length ? { source: result.source, keys } : null;
}

// Zola's top-level keys (util/hugo.js formatZola): the rest go under [extra], tags under
// [taxonomies]
const ZOLA_TOP_LEVEL = ["title", "description", "date", "draft"];

// The top-level front matter keys this note is written with (util/hugo.js formatOutput): a title
// only when it has one, and Jekyll's and Hexo's published: false only on a draft
function keysNoteWrites(settings, note) {
  const keys = new Set(keysHomepostWrites(settings));
  if (!note.title) keys.delete("title");
  const { generator } = settings;
  if ((generator === "jekyll" || generator === "hexo") && note.draft) keys.add("published");
  if (generator !== "zola") return keys;
  const zola = new Set(["draft"]);
  for (const key of keys) {
    if (ZOLA_TOP_LEVEL.includes(key)) zola.add(key);
    else if (key !== (settings.tagsKey || "tags")) zola.add("extra");
  }
  if (settings.tagsKey !== "none" && formatTags(String(note.tags || "")).length) {
    zola.add("taxonomies");
  }
  return zola;
}

// The saved required keys (requiredKeys) this note won't be written with, in their order. note is
// { title, tags, draft }.
function missingKeys(required, settings, note) {
  if (!required?.keys?.length) return [];
  const writes = keysNoteWrites(settings, note);
  return required.keys.map(({ key }) => key).filter((key) => !writes.has(key));
}

module.exports = {
  samplePosts,
  frontMatterKeys,
  keysHomepostWrites,
  comparePosts,
  compareSchema,
  schemaSettings,
  checkPosts,
  requiredKeys,
  missingKeys,
  TYPE_NAMES,
};
