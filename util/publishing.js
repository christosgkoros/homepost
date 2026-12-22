const { createDatePath, formatTitle } = require("./formatting");

const FRONT_MATTER = ["toml", "yaml"];
const DEFAULT_CONTENT_DIR = "content/notes";
const PLACEHOLDER = /\{(\w*)\}/g;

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

module.exports = { DEFAULT_CONTENT_DIR, defaultUrlTemplate, publishingSettings, notePath, postUrl };
