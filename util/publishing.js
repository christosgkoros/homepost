const { createDatePath, formatTitle } = require("./formatting");

const FRONT_MATTER = ["toml", "yaml"];
// Hugo's own content root: the suggested folder, and always offered in the folder choice
const DEFAULT_CONTENT_DIR = "content";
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

// The saved row (db/settings.js get) with defaults filled in. A NULL template means the
// default; an empty one means no post links.
function publishingSettings(row, config) {
  return {
    contentDir: row?.contentDir || DEFAULT_CONTENT_DIR,
    pathTemplate: row?.pathTemplate || DEFAULT_PATH_TEMPLATE,
    frontMatter: FRONT_MATTER.includes(row?.frontMatter) ? row.frontMatter : "toml",
    urlTemplate: row?.urlTemplate ?? defaultUrlTemplate(config.hugo_host),
    branch: row?.branch || "",
    draft: Boolean(row?.draft),
  };
}

// Fills {yyyy}, {mm}, {dd} and {slug}; unknown placeholders become empty
function fillTemplate(template, date, title, encode = (value) => value) {
  const [yyyy, mm, dd] = createDatePath(date).split("/");
  const values = { yyyy, mm, dd, slug: formatTitle(title) };
  return template.replace(PLACEHOLDER, (_, name) => encode(values[name] ?? ""));
}

// A NULL or empty template means the default layout. The same title on the same day gives the
// same path, so publishing it again updates the file.
function notePath(contentDir, pathTemplate, date, title) {
  return `${contentDir}/${fillTemplate(pathTemplate || DEFAULT_PATH_TEMPLATE, date, title)}`;
}

// Each preset with the path a note titled "My note" would get today
function pathLayouts(contentDir, date = new Date()) {
  return PATH_PRESETS.map((preset) => ({
    ...preset,
    example: notePath(contentDir, preset.template, date, "My note"),
  }));
}

function postUrl(template, date, title) {
  if (!template) return "";
  return fillTemplate(template, date, title, encodeURIComponent);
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

// Relative, no leading /, no . or .. segments, plain characters only
function contentDirError(dir) {
  if (!dir || dir.length > 200) return "Enter a content folder, such as content or content/posts.";
  if (dir.startsWith("/")) return "The content folder must be relative (no leading /).";
  const segments = dir.split("/");
  if (segments.some((s) => s === "." || s === "..")) {
    return "The content folder can't contain . or .. segments.";
  }
  if (!segments.every((s) => SEGMENT.test(s))) {
    return "Use letters, digits, dots, dashes and underscores, separated by single slashes.";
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

// The folder choice (views/mixins/content-dir.pug): the radio content_dir holds a listed
// folder, or OTHER_DIR for the content_dir_other text field. Without a radio (the text-only
// form shown when listing failed) the text field is the answer. Trailing slashes are dropped.
const OTHER_DIR = "_other";
function chosenContentDir(body) {
  const choice = formText(body, "content_dir");
  const dir = !choice || choice === OTHER_DIR ? formText(body, "content_dir_other") : choice;
  return trimTrailingSlashes(dir);
}

// A loop, not /\/+$/, which backtracks polynomially on long runs of slashes
function trimTrailingSlashes(text) {
  let end = text.length;
  while (end > 0 && text[end - 1] === "/") end--;
  return text.slice(0, end);
}

// The folders offered: Hugo's content root first, then the repo's folders under it
function contentDirOptions(folders) {
  return [DEFAULT_CONTENT_DIR, ...folders.filter((folder) => folder !== DEFAULT_CONTENT_DIR)];
}

// What the folder choice starts with: the saved folder if there is one, else Hugo's content root
function suggestedContentDir(current) {
  return current || DEFAULT_CONTENT_DIR;
}

// The settings form body, trimmed and validated: { values, errors }
function parseSettingsForm(body) {
  const text = (name) => formText(body, name);
  const preset = text("path_preset");
  const custom = preset === "custom";
  const isPreset = PATH_PRESETS.some((p) => p.template === preset);
  const values = {
    contentDir: chosenContentDir(body),
    pathTemplate: custom ? text("path_template") : preset,
    frontMatter: text("front_matter"),
    urlTemplate: text("url_template"),
    branch: text("branch"),
    draft: body?.draft === "on",
  };
  const errors = [
    contentDirError(values.contentDir),
    custom ? pathTemplateError(values.pathTemplate) : isPreset ? null : "Choose a file layout.",
    FRONT_MATTER.includes(values.frontMatter) ? null : "Choose TOML or YAML front matter.",
    urlTemplateError(values.urlTemplate),
    branchError(values.branch),
  ].filter(Boolean);
  return { values, errors };
}

module.exports = {
  DEFAULT_CONTENT_DIR,
  OTHER_DIR,
  chosenContentDir,
  contentDirOptions,
  suggestedContentDir,
  DEFAULT_PATH_TEMPLATE,
  PATH_PRESETS,
  defaultUrlTemplate,
  publishingSettings,
  contentDirError,
  pathTemplateError,
  pathLayouts,
  urlTemplateError,
  branchError,
  parseSettingsForm,
  notePath,
  postUrl,
};
