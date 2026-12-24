const { createDatePath, noteSlug } = require("./formatting");

const FRONT_MATTER = ["toml", "yaml"];
// The site generators offered on /settings; a NULL or unknown saved value means hugo
const GENERATORS = [
  { value: "hugo", label: "Hugo" },
  { value: "jekyll", label: "Jekyll" },
  { value: "other", label: "Other Markdown site" },
];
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
  { template: DEFAULT_PATH_TEMPLATE, label: "By date (default)" },
  { template: "{slug}.md", label: "Flat" },
  { template: "{slug}/index.md", label: "Page bundle" },
  { template: "{yyyy}-{mm}-{dd}-{slug}.md", label: "Date-prefixed" },
];

// Without a saved template, links follow the HUGO_HOST pattern of the single-user setup
function defaultUrlTemplate(host) {
  return host ? `${host.replace(/\/+$/, "")}/notes/{yyyy}/{mm}/{dd}/{slug}/` : "";
}

// Hugo keeps draft = true off the site and Jekyll published: false (see util/hugo.js draftLine).
// Other sites would publish the file anyway, so they get no draft choice and every note is published.
function supportsDrafts(generator) {
  return generator === "hugo" || generator === "jekyll";
}

// The saved row (db/settings.js get) with defaults filled in. A NULL template means the
// default; an empty one means no post links.
function publishingSettings(row, config) {
  const generator = isGenerator(row?.generator) ? row.generator : "hugo";
  return {
    generator,
    contentDir: row?.contentDir || DEFAULT_CONTENT_DIR,
    pathTemplate: row?.pathTemplate || DEFAULT_PATH_TEMPLATE,
    frontMatter: FRONT_MATTER.includes(row?.frontMatter) ? row.frontMatter : "toml",
    urlTemplate: row?.urlTemplate ?? defaultUrlTemplate(config.hugo_host),
    branch: row?.branch || "",
    draft: supportsDrafts(generator) && Boolean(row?.draft),
    imageDir: row?.imageDir || DEFAULT_IMAGE_DIR,
    imageUrl: row?.imageUrl || DEFAULT_IMAGE_URL,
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

// Each preset with the path a note titled "My note" would get today
function pathLayouts(contentDir, date = new Date()) {
  return PATH_PRESETS.map((preset) => ({
    ...preset,
    example: notePath(contentDir, preset.template, date, "My note"),
  }));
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
    return "The post URL template must be a full URL, such as https://example.com/notes/{slug}/";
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

// The settings form body, trimmed and validated: { values, errors }
function parseSettingsForm(body) {
  const text = (name) => formText(body, name);
  const preset = text("path_preset");
  const custom = preset === "custom";
  const isPreset = PATH_PRESETS.some((p) => p.template === preset);
  const generator = text("generator");
  const values = {
    generator,
    contentDir: chosenContentDir(body),
    pathTemplate: custom ? text("path_template") : preset,
    frontMatter: text("front_matter"),
    urlTemplate: text("url_template"),
    branch: text("branch"),
    draft: supportsDrafts(generator) && body?.draft === "on",
    imageDir: trimTrailingSlashes(text("image_dir")),
    imageUrl: trimTrailingSlashes(text("image_url")),
  };
  const errors = [
    isGenerator(generator) ? null : "Choose Hugo, Jekyll or Other Markdown site.",
    contentDirError(values.contentDir),
    custom ? pathTemplateError(values.pathTemplate) : isPreset ? null : "Choose a file layout.",
    FRONT_MATTER.includes(values.frontMatter) ? null : "Choose TOML or YAML front matter.",
    urlTemplateError(values.urlTemplate),
    branchError(values.branch),
    imageDirError(values.imageDir),
    imageUrlError(values.imageUrl),
  ].filter(Boolean);
  return { values, errors };
}

module.exports = {
  GENERATORS,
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
  notePath,
  postUrl,
};
