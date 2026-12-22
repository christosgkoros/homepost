const { createDatePath, formatTitle } = require("./formatting");

const FRONT_MATTER = ["toml", "yaml"];
const DEFAULT_CONTENT_DIR = "content/notes";
const PLACEHOLDER = /\{(\w*)\}/g;
const PLACEHOLDERS = ["yyyy", "mm", "dd", "slug"];
const SEGMENT = /^[A-Za-z0-9._-]+$/;

// Without a saved template, links follow the HUGO_HOST pattern of the single-user setup
function defaultUrlTemplate(host) {
  return host ? `${host.replace(/\/+$/, "")}/notes/{yyyy}/{mm}/{dd}/{slug}/` : "";
}

// The saved row (db/settings.js get) with defaults filled in. A NULL template means the
// default; an empty one means no post links.
function publishingSettings(row, config) {
  return {
    contentDir: row?.contentDir || DEFAULT_CONTENT_DIR,
    frontMatter: FRONT_MATTER.includes(row?.frontMatter) ? row.frontMatter : "toml",
    urlTemplate: row?.urlTemplate ?? defaultUrlTemplate(config.hugo_host),
    branch: row?.branch || "",
    draft: Boolean(row?.draft),
  };
}

function notePath(contentDir, date, title) {
  return `${contentDir}/${createDatePath(date)}/${formatTitle(title)}.md`;
}

// Fills {yyyy}, {mm}, {dd} and {slug}; unknown placeholders become empty
function postUrl(template, date, title) {
  if (!template) return "";
  const [yyyy, mm, dd] = createDatePath(date).split("/");
  const values = { yyyy, mm, dd, slug: formatTitle(title) };
  return template.replace(PLACEHOLDER, (_, name) => encodeURIComponent(values[name] ?? ""));
}

// Relative, no leading /, no . or .. segments, plain characters only
function contentDirError(dir) {
  if (!dir || dir.length > 200) return "Enter a content folder, such as content/notes.";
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
  return dir.replace(/\/+$/, "");
}

// What the folder choice starts with: the saved folder if there is one, else the default only
// when the repo has it or has no folders to pick from
function suggestedContentDir(folders, current) {
  if (current) return current;
  if (!folders.length || folders.includes(DEFAULT_CONTENT_DIR)) return DEFAULT_CONTENT_DIR;
  return "";
}

// The settings form body, trimmed and validated: { values, errors }
function parseSettingsForm(body) {
  const text = (name) => formText(body, name);
  const values = {
    contentDir: chosenContentDir(body),
    frontMatter: text("front_matter"),
    urlTemplate: text("url_template"),
    branch: text("branch"),
    draft: body?.draft === "on",
  };
  const errors = [
    contentDirError(values.contentDir),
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
  suggestedContentDir,
  defaultUrlTemplate,
  publishingSettings,
  contentDirError,
  urlTemplateError,
  branchError,
  parseSettingsForm,
  notePath,
  postUrl,
};
