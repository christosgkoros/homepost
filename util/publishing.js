const { createDatePath, noteSlug } = require("./formatting");

const FRONT_MATTER = ["toml", "yaml"];
// The site generators offered on /settings; a NULL or unknown saved value means hugo
const GENERATORS = [
  { value: "hugo", label: "Hugo" },
  { value: "jekyll", label: "Jekyll" },
  { value: "eleventy", label: "Eleventy (Build Awesome)" },
  { value: "hexo", label: "Hexo" },
  { value: "zola", label: "Zola" },
  { value: "astro", label: "Astro" },
  { value: "other", label: "Other Markdown site" },
];
const CHOOSE_GENERATOR = "Choose Hugo, Jekyll, Eleventy, Hexo, Zola, Astro or Other Markdown site.";
const isGenerator = (value) => GENERATORS.some((g) => g.value === value);
// Hugo's own content root: the suggested folder, and always offered in the folder choice
const DEFAULT_CONTENT_DIR = "content";
// Where photos go when the note isn't a page bundle, and how notes link to them: Hugo's static
// folder, which it serves from the site root. A NULL or empty saved value means these.
const DEFAULT_IMAGE_DIR = "static/images";
const DEFAULT_IMAGE_URL = "/images";
const PLACEHOLDER = /\{(\w*)\}/g;
const PLACEHOLDERS = ["yyyy", "mm", "dd", "slug"];
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const DEFAULT_PATH_TEMPLATE = "{yyyy}/{mm}/{dd}/{slug}.md";
// The file layouts offered on /settings; anything else is a custom template
const PATH_PRESETS = [
  { template: DEFAULT_PATH_TEMPLATE, label: "By date" },
  { template: "{slug}.md", label: "Flat" },
  { template: "{slug}/index.md", label: "Page bundle" },
  { template: "{yyyy}-{mm}-{dd}-{slug}.md", label: "Date-prefixed" },
];

// The front matter key names offered for a note's date and its tags (util/hugo.js formatOutput):
// Astro's blog template uses pubDate, AstroPaper pubDatetime; none writes no tags at all
const DATE_KEYS = ["date", "pubDate", "publishDate", "pubDatetime"];
const TAGS_KEYS = ["tags", "categories", "keywords", "none"];
// The key names offered for a description taken from the note's first sentence (formatting.js
// noteExcerpt), which Astro's blog template requires. None (NULL) writes no description line.
const DESCRIPTION_KEYS = ["description", "summary", "excerpt"];
const descriptionKeyOrNull = (key) => (DESCRIPTION_KEYS.includes(key) ? key : null);

// Each generator's defaults: what a NULL saved value means and what switching generator on
// /settings fills in. Extra front matter is the exception for NULL: clearing it saves NULL, so a
// NULL there always means none. Other Markdown sites get Hugo's.
const HUGO_DEFAULTS = {
  contentDir: DEFAULT_CONTENT_DIR,
  pathTemplate: DEFAULT_PATH_TEMPLATE,
  frontMatter: "toml",
  imageDir: DEFAULT_IMAGE_DIR,
  imageUrl: DEFAULT_IMAGE_URL,
  extraFrontMatter: [],
  dateKey: "date",
  tagsKey: "tags",
};
const GENERATOR_DEFAULTS = {
  hugo: HUGO_DEFAULTS,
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
  // As in 11ty/eleventy-base-blog: content/blog's blog.11tydata.js adds the posts tag and the
  // layout, and public/ is copied to the site root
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
  // Hexo's defaults (hexo.io/docs/configuration, writing): posts in source/_posts named after
  // :title, YAML front matter, and source/ copied to the site root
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
  // Zola's (getzola.org/documentation/content): a section is a folder under content/ with an
  // _index.md, front matter is TOML (or YAML, since Zola 0.17), and static/ is copied to the site
  // root. util/hugo.js formatOutput writes its [taxonomies] and [extra] tables.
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
  // withastro/astro examples/blog (src/content.config.ts): posts in src/content/blog, a required
  // pubDate and description, and public/ copied to the site root. Its schema has no tags key, and
  // zod drops unknown keys, so tags are written anyway. Setup follows the site's own schema
  // (util/postCheck.js schemaSettings).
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
  other: HUGO_DEFAULTS,
};
const defaultsFor = (generator) => GENERATOR_DEFAULTS[isGenerator(generator) ? generator : "hugo"];
// The fields a generator switch can change, named as in the "Settings saved" notice
const DEFAULT_FIELDS = {
  contentDir: "content folder",
  pathTemplate: "file layout",
  frontMatter: "front matter",
  imageDir: "photo folder",
  imageUrl: "photo URL prefix",
  extraFrontMatter: "extra front matter",
  dateKey: "date key",
  tagsKey: "tags key",
  // Only Astro's defaults have one; for the others it is null, no description
  descriptionKey: "description",
};

// Jekyll can't keep images next to a post without a plugin, and Hexo's post asset folders are a
// folder next to the post's .md file, not a page bundle. Jekyll reads only YAML front matter,
// Eleventy reads YAML by default (TOML needs a custom front matter engine), and Hexo reads YAML
// (or JSON, which Homepost doesn't write).
const isPageBundle = (template) => template.endsWith("/index.md");
const offersPageBundle = (generator) => generator !== "jekyll" && generator !== "hexo";
const offersToml = (generator) => !["jekyll", "eleventy", "hexo", "astro"].includes(generator);
// Why /settings refuses a page bundle or TOML for the generators that don't offer them
const PAGE_BUNDLE_REFUSED = {
  jekyll: "Jekyll can't keep photos next to a post, so choose a layout other than Page bundle.",
  hexo: "Hexo keeps a post's photos in a folder named after it, not in a page bundle, so choose a layout other than Page bundle.",
};
const TOML_REFUSED = {
  jekyll: "Jekyll reads only YAML front matter, so choose YAML.",
  eleventy: "Eleventy reads YAML front matter by default, so choose YAML.",
  hexo: "Hexo reads YAML front matter, not TOML, so choose YAML.",
  astro: "Astro's content collections read YAML front matter, so choose YAML.",
};

// Without a saved template, links follow the HUGO_HOST pattern of the single-user setup
function defaultUrlTemplate(host) {
  return host ? `${host.replace(/\/+$/, "")}/notes/{yyyy}/{mm}/{dd}/{slug}/` : "";
}

// Hugo and Zola keep draft = true off the site, and Jekyll and Hexo published: false (see util/hugo.js
// draftLine; Hexo's front matter docs list published, and it leaves out unpublished posts).
// Eleventy has no drafts of its own: only a site that leaves out draft: true pages, as
// eleventy-base-blog's drafts preprocessor does, gets them (siteSkipsDrafts). Other sites would
// publish the file anyway, so they get no draft choice and every note is published. That includes
// Astro, which has had no draft convention since content collections replaced draft handling.
function supportsDrafts(generator, siteSkipsDrafts = false) {
  if (generator === "eleventy") return Boolean(siteSkipsDrafts);
  return ["hugo", "jekyll", "hexo", "zola"].includes(generator);
}

// The saved row (db/settings.js get) with defaults filled in. A NULL template means the
// default; an empty one means no post links.
function publishingSettings(row, config) {
  const generator = isGenerator(row?.generator) ? row.generator : "hugo";
  const defaults = defaultsFor(generator);
  // Only Eleventy asks; it says nothing about the other generators
  const siteSkipsDrafts = generator === "eleventy" && row?.siteSkipsDrafts === true;
  return {
    generator,
    contentDir: row?.contentDir || defaults.contentDir,
    pathTemplate: row?.pathTemplate || defaults.pathTemplate,
    frontMatter: FRONT_MATTER.includes(row?.frontMatter) ? row.frontMatter : defaults.frontMatter,
    urlTemplate: row?.urlTemplate ?? defaultUrlTemplate(config.hugo_host),
    branch: row?.branch || "",
    siteSkipsDrafts,
    draft: supportsDrafts(generator, siteSkipsDrafts) && Boolean(row?.draft),
    imageDir: row?.imageDir || defaults.imageDir,
    imageUrl: row?.imageUrl || defaults.imageUrl,
    extraFrontMatter: Array.isArray(row?.extraFrontMatter) ? row.extraFrontMatter : [],
    dateKey: DATE_KEYS.includes(row?.dateKey) ? row.dateKey : defaults.dateKey,
    tagsKey: TAGS_KEYS.includes(row?.tagsKey) ? row.tagsKey : defaults.tagsKey,
    descriptionKey: descriptionKeyOrNull(row?.descriptionKey),
    // The content schema's image key, such as heroImage, for Astro only (util/hugo.js formatOutput)
    ...(generator === "astro" ? { imageKey: astroImageKey(row?.imageKey) } : {}),
  };
}

// Fills {yyyy}, {mm}, {dd} and {slug}; unknown placeholders become empty. An untitled note's slug
// comes from its first words and the time, see formatting.js noteSlug.
function fillTemplate(template, date, title, note, encode = (value) => value) {
  const [yyyy, mm, dd] = createDatePath(date).split("/");
  const values = { yyyy, mm, dd, slug: noteSlug(title, note, date) };
  return template.replace(PLACEHOLDER, (_, name) => encode(values[name] ?? ""));
}

// A NULL or empty template means the default layout. The same title on the same day gives the
// same path, so publishing it again updates the file; an untitled note has the time in its slug.
function notePath(contentDir, pathTemplate, date, title, note = "") {
  const template = pathTemplate || DEFAULT_PATH_TEMPLATE;
  return `${contentDir}/${fillTemplate(template, date, title, note)}`;
}

// The presets the generator can use, its default marked, each with the path a post titled
// "My post" would get today (shown on /settings, which says "post", not "note")
function pathLayouts(contentDir, date = new Date(), generator = "hugo") {
  const { pathTemplate } = defaultsFor(generator);
  return PATH_PRESETS.filter((p) => offersPageBundle(generator) || !isPageBundle(p.template)).map(
    (preset) => ({
      ...preset,
      label: preset.template === pathTemplate ? `${preset.label} (default)` : preset.label,
      example: notePath(contentDir, preset.template, date, "My post"),
    }),
  );
}

function postUrl(template, date, title, note = "") {
  if (!template) return "";
  return fillTemplate(template, date, title, note, encodeURIComponent);
}

// Known placeholders only, needs {slug}, ends in .md; relative, with no empty, . or .. segments
// and only contentDirError's characters outside the placeholders
function pathTemplateError(template) {
  if (!template) return "Enter a file layout, such as {slug}.md.";
  if (template.length > 200) return "The file layout is too long.";
  const unknown = [...template.matchAll(PLACEHOLDER)].find((m) => !PLACEHOLDERS.includes(m[1]));
  if (unknown) return `Unknown placeholder ${unknown[0]}: use {yyyy}, {mm}, {dd} and {slug}.`;
  if (!template.includes("{slug}")) return "The file layout must include {slug}.";
  if (!template.endsWith(".md")) return "The file layout must end in .md.";
  if (template.startsWith("/")) return "The file layout must be relative (no leading /).";
  const segments = template.split("/");
  if (segments.some((s) => s === "." || s === "..")) {
    return "The file layout can't contain . or .. segments.";
  }
  if (segments.some((s) => s === "")) return "The file layout can't contain empty segments (//).";
  if (!/^[A-Za-z0-9._/-]*$/.test(template.replace(PLACEHOLDER, ""))) {
    return "Use placeholders, letters, digits, dots, dashes and underscores, separated by slashes.";
  }
  return null;
}

// Relative, no leading /, no . or .. segments, plain characters only. name and example go in
// the messages, such as "content folder" and "content or content/posts".
function folderError(dir, name, example) {
  if (!dir || dir.length > 200) return `Enter a ${name}, such as ${example}.`;
  if (dir.startsWith("/")) return `The ${name} must be relative (no leading /).`;
  const segments = dir.split("/");
  if (segments.some((s) => s === "." || s === "..")) {
    return `The ${name} can't contain . or .. segments.`;
  }
  if (!segments.every((s) => SEGMENT.test(s))) {
    return "Use letters, digits, dots, dashes and underscores, separated by single slashes.";
  }
  return null;
}

function contentDirError(dir) {
  return folderError(dir, "content folder", "content or content/posts");
}

// Empty means the default, static/images
function imageDirError(dir) {
  if (!dir) return null;
  return folderError(dir, "photo folder", "static/images or assets/images");
}

// Empty means the default, /images. Otherwise a path on the site: a leading /, then plain
// segments with no . or .. ones and no trailing slash. Full https:// prefixes aren't offered.
function imageUrlError(prefix) {
  if (!prefix) return null;
  if (prefix.length > 200) return "The photo URL prefix is too long.";
  if (!prefix.startsWith("/")) {
    return "The photo URL prefix must start with /, such as /images or /assets/images.";
  }
  if (prefix.endsWith("/")) return "The photo URL prefix can't end with /.";
  const segments = prefix.slice(1).split("/");
  if (segments.some((s) => s === "." || s === "..")) {
    return "The photo URL prefix can't contain . or .. segments.";
  }
  if (!segments.every((s) => SEGMENT.test(s))) {
    return "Use letters, digits, dots, dashes and underscores in the photo URL prefix, separated by single slashes.";
  }
  return null;
}

// Empty means no post links. Otherwise an https URL using only the known placeholders.
function urlTemplateError(template) {
  if (!template) return null;
  if (template.length > 500) return "The post URL template is too long.";
  const unknown = [...template.matchAll(PLACEHOLDER)].find((m) => !PLACEHOLDERS.includes(m[1]));
  if (unknown) return `Unknown placeholder ${unknown[0]}: use {yyyy}, {mm}, {dd} and {slug}.`;
  let url;
  try {
    url = new URL(postUrl(template, new Date(2026, 0, 5), "A note"));
  } catch {
    return "The post URL template must be a full URL, such as https://example.com/posts/{slug}/";
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    return "The post URL template must be an https URL.";
  }
  return null;
}

// Empty means the repo's default branch. A conservative subset of git's ref name rules.
function branchError(branch) {
  if (!branch) return null;
  const ok =
    branch.length <= 200 &&
    /^[A-Za-z0-9._/-]+$/.test(branch) &&
    branch.split("/").every((s) => s && !s.startsWith(".") && !s.endsWith(".lock")) &&
    !branch.includes("..") &&
    !branch.startsWith("-") &&
    !branch.endsWith(".");
  return ok ? null : "That isn't a valid branch name.";
}

// Extra front matter: fixed keys written into every note after Homepost's own, such as Jekyll's
// layout: post. Stored as [{ key, value }] (jsonb keeps an array's order, not an object's), where
// value is a string, a boolean or a list of strings. util/hugo.js formatOutput escapes them.
const FIELD_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;
// Homepost's own keys: the title, the draft keys, and the chosen date, tags and description keys
// (see reservedKeys). A name that isn't chosen, such as date when pubDate is, is free.
const RESERVED_KEYS = ["title", "draft", "published"];
function reservedKeys({ dateKey = "date", tagsKey = "tags", descriptionKey = null } = {}) {
  return [
    ...RESERVED_KEYS,
    dateKey,
    ...(tagsKey === "none" ? [] : [tagsKey]),
    ...(descriptionKey ? [descriptionKey] : []),
  ].map((key) => key.toLowerCase());
}
const MAX_FIELDS = 20;
const MAX_FIELD_VALUE = 200;
const MAX_LIST_ITEMS = 20;
const MAX_FIELDS_TEXT = 10000;

// Drops one pair of matching surrounding quotes; nothing is unescaped
function unquote(text) {
  const quoted = /^(["']).*\1$/s.test(text) && text.length >= 2;
  return quoted ? text.slice(1, -1) : text;
}

// One `key: value` per line, blank lines skipped. true and false are booleans, [a, b] is a list
// of strings, anything else a string with surrounding quotes trimmed: { fields, errors }. keys are
// the chosen { dateKey, tagsKey, descriptionKey }, which an extra key can't repeat.
function parseFrontMatterFields(text, keys = {}) {
  if (typeof text !== "string" || !text.trim()) return { fields: [], errors: [] };
  if (text.length > MAX_FIELDS_TEXT)
    return { fields: [], errors: ["The extra front matter is too long."] };
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > MAX_FIELDS) {
    return { fields: [], errors: [`Add at most ${MAX_FIELDS} extra front matter keys.`] };
  }
  const fields = [];
  const errors = [];
  const seen = new Set();
  const reserved = reservedKeys(keys);
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon === -1) {
      errors.push(
        `Write extra front matter as key: value, one per line (not ${line.slice(0, 50)}).`,
      );
      continue;
    }
    const key = line.slice(0, colon).trim();
    const raw = line.slice(colon + 1).trim();
    if (!FIELD_KEY.test(key)) {
      errors.push(
        `The front matter key ${key.slice(0, 50) || "(empty)"} must start with a letter or _ and use only letters, digits, _ and -.`,
      );
      continue;
    }
    const lower = key.toLowerCase();
    if (reserved.includes(lower)) {
      errors.push(`Homepost writes ${key} itself, so it can't be an extra front matter key.`);
      continue;
    }
    if (seen.has(lower)) {
      errors.push(`The front matter key ${key} is there more than once.`);
      continue;
    }
    seen.add(lower);
    const { value, error } = parseFieldValue(key, raw);
    if (error) errors.push(error);
    else fields.push({ key, value });
  }
  return { fields: errors.length ? [] : fields, errors };
}

function parseFieldValue(key, raw) {
  if (raw === "") return { error: `Give the front matter key ${key} a value.` };
  if (raw === "true" || raw === "false") return { value: raw === "true" };
  if (raw.startsWith("[") && raw.endsWith("]")) {
    const inner = raw.slice(1, -1).trim();
    const items = inner ? inner.split(",").map((item) => unquote(item.trim())) : [];
    if (items.length > MAX_LIST_ITEMS) {
      return { error: `The list for ${key} can have at most ${MAX_LIST_ITEMS} items.` };
    }
    if (items.some((item) => item.length > MAX_FIELD_VALUE)) {
      return { error: `Keep each item for ${key} to ${MAX_FIELD_VALUE} characters or fewer.` };
    }
    return { value: items };
  }
  const value = unquote(raw);
  if (value.length > MAX_FIELD_VALUE) {
    return { error: `Keep the value for ${key} to ${MAX_FIELD_VALUE} characters or fewer.` };
  }
  return { value };
}

// A string that would read back as something else (a boolean, a list, a quoted or blank string,
// one with spaces at either end or a comma in a list) is shown in double quotes
function showString(text, inList = false) {
  const ambiguous =
    text === "" ||
    text !== text.trim() ||
    /^["']/.test(text) ||
    /["']$/.test(text) ||
    (!inList &&
      (text === "true" || text === "false" || (text.startsWith("[") && text.endsWith("]"))));
  return ambiguous ? `"${text}"` : text;
}

// The saved fields in the textarea's form, one `key: value` per line
function formatFrontMatterFields(fields) {
  return (Array.isArray(fields) ? fields : [])
    .map(({ key, value }) => {
      if (typeof value === "boolean") return `${key}: ${value}`;
      if (Array.isArray(value))
        return `${key}: [${value.map((v) => showString(v, true)).join(", ")}]`;
      return `${key}: ${showString(String(value))}`;
    })
    .join("\n");
}

const formText = (body, name) => (typeof body?.[name] === "string" ? body[name].trim() : "");

// The content folder text field (views/mixins/content-dir.pug), trimmed, without trailing slashes
function chosenContentDir(body) {
  return trimTrailingSlashes(formText(body, "content_dir"));
}

// A loop, not /\/+$/, which backtracks polynomially on long runs of slashes
function trimTrailingSlashes(text) {
  let end = text.length;
  while (end > 0 && text[end - 1] === "/") end--;
  return text.slice(0, end);
}

// What the folder field starts with: the saved folder if there is one, else Hugo's content root
function suggestedContentDir(current) {
  return current || DEFAULT_CONTENT_DIR;
}

// The /setup/content form: the site type, its content folder, and for Jekyll the photo URL
// prefix and post URL template read from its _config.yml, for Hexo and Zola the post URL template,
// and for Zola whether its config lacks a tags taxonomy (hidden fields, so validated again):
// { values, errors }. values hold the generator's defaults for the rest, for db/settings.js
// saveSetup; a null urlTemplate or tagsKey means keep the saved one. A folder that is some generator's
// default follows the chosen generator, so switching site type moves content to _posts.
function parseSetupForm(body) {
  const generator = formText(body, "generator");
  const defaults = defaultsFor(generator);
  const typed = chosenContentDir(body);
  const isDefault = GENERATORS.some((g) => defaultsFor(g.value).contentDir === typed);
  const jekyll = generator === "jekyll";
  const hexo = generator === "hexo";
  const zola = generator === "zola";
  const astro = generator === "astro";
  const imageUrl = jekyll ? trimTrailingSlashes(formText(body, "image_url")) : "";
  const urlTemplate = jekyll || hexo || zola || astro ? formText(body, "url_template") : "";
  const values = {
    generator,
    contentDir: isDefault ? defaults.contentDir : typed,
    pathTemplate: defaults.pathTemplate,
    frontMatter: defaults.frontMatter,
    imageDir: defaults.imageDir,
    imageUrl: imageUrl || defaults.imageUrl,
    extraFrontMatter: defaults.extraFrontMatter,
    urlTemplate: urlTemplate || null,
    // From detection (util/siteDetection.js siteSkipsDrafts), for Eleventy only
    siteSkipsDrafts: generator === "eleventy" && body?.site_skips_drafts === "on",
    // From detection (util/siteDetection.js hexoDeploys), for Hexo only
    hexoDeploys: hexo && body?.hexo_deploys === "on",
    // From detection (util/siteDetection.js zolaSuggestions): Zola fails to build a page whose
    // tags taxonomy the config doesn't define, so such a site gets no tags
    tagsKey: zola ? (body?.zola_no_tags === "on" ? "none" : "tags") : null,
    ...(astro ? astroSchemaKeys(body, defaults) : {}),
  };
  const errors = [
    isGenerator(generator) ? null : CHOOSE_GENERATOR,
    contentDirError(values.contentDir),
    imageUrlError(imageUrl),
    urlTemplateError(urlTemplate),
  ].filter(Boolean);
  return { values, errors };
}

// An Astro site's keys read from its content schema at setup (util/postCheck.js schemaSettings),
// as hidden fields, so checked again: anything not offered falls back to Astro's defaults. With
// schema_read on, a missing description key means the schema has none, so none is written.
function astroSchemaKeys(body, defaults) {
  const key = (name, offered) =>
    offered.includes(formText(body, name)) ? formText(body, name) : null;
  const tagsKeys = TAGS_KEYS.filter((k) => k !== "none");
  return {
    dateKey: key("date_key", DATE_KEYS) || defaults.dateKey,
    tagsKey: key("tags_key", tagsKeys) || defaults.tagsKey,
    descriptionKey:
      key("description_key", DESCRIPTION_KEYS) ||
      (body?.schema_read === "on" ? null : defaults.descriptionKey),
    imageKey: astroImageKey(formText(body, "image_key")),
  };
}

// A plain key name that isn't one Homepost writes itself, or null
function astroImageKey(key) {
  const ok = typeof key === "string" && FIELD_KEY.test(key);
  return ok && !reservedKeys().includes(key.toLowerCase()) ? key : null;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Picking a generator other than the saved one (from) replaces each field that still holds the
// old generator's default with the new one's, and keeps the fields the user changed. An empty
// photo field means the old default, and is filled in. Returns the fields whose value changed.
function switchGenerator(values, from) {
  const to = values.generator;
  if (!isGenerator(to) || !isGenerator(from) || to === from) return [];
  const withNull = (defaults) => ({ descriptionKey: null, ...defaults });
  const [oldDefaults, newDefaults] = [withNull(defaultsFor(from)), withNull(defaultsFor(to))];
  const isOldDefault = (field) =>
    same(values[field], oldDefaults[field]) ||
    ((field === "imageDir" || field === "imageUrl") && values[field] === "");
  const changed = Object.keys(DEFAULT_FIELDS).filter(
    (field) =>
      !same(oldDefaults[field], newDefaults[field]) &&
      isOldDefault(field) &&
      !same(values[field], newDefaults[field]),
  );
  for (const field of changed) values[field] = newDefaults[field];
  if (changed.includes("extraFrontMatter")) {
    values.extraFrontMatterText = formatFrontMatterFields(values.extraFrontMatter);
  }
  return changed;
}

// What the "Settings saved" notice adds for the fields switchGenerator changed ("" for none).
// Unknown field names are skipped: they come from the query string.
function switchNotice(generator, changed) {
  const names = changed
    .filter((f) => Object.hasOwn(DEFAULT_FIELDS, f))
    .map((f) => DEFAULT_FIELDS[f]);
  const site = GENERATORS.find((g) => g.value === generator);
  if (!names.length || !site) return "";
  return `Changed to ${site.label}'s defaults: ${names.join(", ")}.`;
}

// The settings form body, trimmed and validated: { values, errors, changed }. from is the saved
// generator: picking another one fills in its defaults first (see switchGenerator).
function parseSettingsForm(body, from) {
  const text = (name) => formText(body, name);
  const preset = text("path_preset");
  const custom = preset === "custom";
  const isPreset = PATH_PRESETS.some((p) => p.template === preset);
  const generator = text("generator");
  // A form without the key choices (an older page) keeps the saved generator's defaults, which a
  // generator switch then replaces
  const keyDefaults = defaultsFor(isGenerator(from) ? from : generator);
  const dateKey = text("date_key") || keyDefaults.dateKey;
  const tagsKey = text("tags_key") || keyDefaults.tagsKey;
  // Empty or "none" means no description line
  const typedDescriptionKey = text("description_key");
  const descriptionKey = typedDescriptionKey === "none" ? "" : typedDescriptionKey;
  const extraText = typeof body?.extra_front_matter === "string" ? body.extra_front_matter : "";
  const extra = parseFrontMatterFields(extraText, {
    dateKey,
    tagsKey,
    descriptionKey: descriptionKeyOrNull(descriptionKey),
  });
  // The box is offered for Eleventy only; the draft default needs it ticked in the same form
  const siteSkipsDrafts = generator === "eleventy" && body?.site_skips_drafts === "on";
  const values = {
    generator,
    contentDir: chosenContentDir(body),
    pathTemplate: custom ? text("path_template") : preset,
    frontMatter: text("front_matter"),
    urlTemplate: text("url_template"),
    branch: text("branch"),
    siteSkipsDrafts,
    draft: supportsDrafts(generator, siteSkipsDrafts) && body?.draft === "on",
    imageDir: trimTrailingSlashes(text("image_dir")),
    imageUrl: trimTrailingSlashes(text("image_url")),
    extraFrontMatter: extra.fields,
    // What was typed, shown again when the form has errors
    extraFrontMatterText: extraText,
    dateKey,
    tagsKey,
    descriptionKey: descriptionKey || null,
  };
  // Typed extra front matter with errors is shown again as it was, not replaced
  const changed = extra.errors.length ? [] : switchGenerator(values, from);
  const errors = [
    isGenerator(generator) ? null : CHOOSE_GENERATOR,
    contentDirError(values.contentDir),
    custom ? pathTemplateError(values.pathTemplate) : isPreset ? null : "Choose a file layout.",
    !offersPageBundle(generator) && isPageBundle(values.pathTemplate)
      ? PAGE_BUNDLE_REFUSED[generator]
      : null,
    FRONT_MATTER.includes(values.frontMatter) ? null : "Choose TOML or YAML front matter.",
    !offersToml(generator) && values.frontMatter === "toml" ? TOML_REFUSED[generator] : null,
    DATE_KEYS.includes(values.dateKey) ? null : `Choose a date key: ${DATE_KEYS.join(", ")}.`,
    TAGS_KEYS.includes(values.tagsKey) ? null : `Choose a tags key: ${TAGS_KEYS.join(", ")}.`,
    values.descriptionKey === null || DESCRIPTION_KEYS.includes(values.descriptionKey)
      ? null
      : `Choose a description key: none, ${DESCRIPTION_KEYS.join(", ")}.`,
    urlTemplateError(values.urlTemplate),
    branchError(values.branch),
    imageDirError(values.imageDir),
    imageUrlError(values.imageUrl),
    ...extra.errors,
  ].filter(Boolean);
  return { values, errors, changed };
}

module.exports = {
  GENERATORS,
  GENERATOR_DEFAULTS,
  DATE_KEYS,
  TAGS_KEYS,
  DESCRIPTION_KEYS,
  FIELD_KEY,
  defaultsFor,
  offersPageBundle,
  offersToml,
  switchNotice,
  supportsDrafts,
  DEFAULT_CONTENT_DIR,
  DEFAULT_IMAGE_DIR,
  DEFAULT_IMAGE_URL,
  chosenContentDir,
  suggestedContentDir,
  DEFAULT_PATH_TEMPLATE,
  PATH_PRESETS,
  defaultUrlTemplate,
  publishingSettings,
  contentDirError,
  imageDirError,
  imageUrlError,
  pathTemplateError,
  pathLayouts,
  urlTemplateError,
  branchError,
  parseSettingsForm,
  parseSetupForm,
  trimTrailingSlashes,
  parseFrontMatterFields,
  formatFrontMatterFields,
  notePath,
  postUrl,
};
