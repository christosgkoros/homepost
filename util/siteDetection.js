const { MAX_READ_BYTES } = require("./githubApp");
const { imageUrlError, trimTrailingSlashes, urlTemplateError } = require("./publishing");

// Guessing the site type from the repo's root at setup, through util/githubApp.js repoReader.
// Only a suggestion: the user can change it on /setup/content, and any doubt means Hugo.
const HUGO_CONFIGS = ["hugo.toml", "hugo.yaml", "hugo.json"];
// Hugo's older config name, which other tools use too, so it counts only with a baseURL in it
const OLD_HUGO_CONFIG = /^config\.(toml|ya?ml|json)$/;
const GEMFILE_JEKYLL = /^[ \t]*gem[ \t]+["']jekyll/m;
// Jekyll's default permalink (style date) for a post with no categories
const JEKYLL_PERMALINK = "/{yyyy}/{mm}/{dd}/{slug}.html";
const JEKYLL_IMAGES = "/assets/images";

// A YAML scalar as written after `key:`: a quoted value up to its closing quote, or a plain one
// up to a # comment. Nothing is unescaped; a quoted value with text after it is null.
function yamlScalar(raw) {
  const text = raw.trim();
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    const end = text.indexOf(quote, 1);
    if (end === -1) return null;
    const rest = text.slice(end + 1).trim();
    return rest === "" || rest.startsWith("#") ? text.slice(1, end) : null;
  }
  if (text.startsWith("#")) return "";
  const comment = text.search(/[ \t]#/);
  return (comment === -1 ? text : text.slice(0, comment)).trim();
}

// The top-level baseurl and url scalars of a _config.yml, read line by line (no YAML parser):
// indented keys belong to some other mapping and are skipped. Missing keys are left out.
function jekyllConfigValues(text) {
  const values = {};
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trimEnd();
    if ((key !== "baseurl" && key !== "url") || Object.hasOwn(values, key)) continue;
    const value = yamlScalar(line.slice(colon + 1));
    if (value !== null) values[key] = value;
  }
  return values;
}

// What a _config.yml's baseurl and url pre-fill, each only if the existing validators accept it:
// { imageUrl, urlTemplate }, either left out. A baseurl that fails drops the url as well.
function jekyllSuggestions({ baseurl, url } = {}) {
  const base = trimTrailingSlashes(baseurl ?? "");
  if (base && imageUrlError(`${base}${JEKYLL_IMAGES}`)) return {};
  const suggestions = base ? { imageUrl: `${base}${JEKYLL_IMAGES}` } : {};
  const site = trimTrailingSlashes(url ?? "");
  // Scheme and host only: no path, query, placeholders or spaces of its own
  if (/^https:\/\/[^/?#{}\s]+$/.test(site)) {
    const urlTemplate = `${site}${base}${JEKYLL_PERMALINK}`;
    if (!urlTemplateError(urlTemplate)) suggestions.urlTemplate = urlTemplate;
  }
  return suggestions;
}

// reader is { listRoot, readFile } (util/githubApp.js repoReader). A root _config.yml or a
// Gemfile naming jekyll means Jekyll, unless a Hugo config is there too: { generator,
// imageUrl?, urlTemplate? }. Files over 64 KB and files that fail to read count as missing.
// Only a failing listRoot rejects.
async function detectSite(reader) {
  const entries = await reader.listRoot();
  const files = new Map(
    (Array.isArray(entries) ? entries : [])
      .filter((entry) => entry?.type === "file" && typeof entry.name === "string")
      .map((entry) => [entry.name, entry]),
  );
  const read = async (name) => {
    if (!(files.get(name)?.size <= MAX_READ_BYTES)) return null;
    try {
      return await reader.readFile(name);
    } catch {
      return null;
    }
  };

  const hasJekyllConfig = files.has("_config.yml");
  const jekyll = hasJekyllConfig || GEMFILE_JEKYLL.test((await read("Gemfile")) ?? "");
  if (!jekyll) return { generator: "hugo" };

  if (HUGO_CONFIGS.some((name) => files.has(name))) return { generator: "hugo" };
  for (const name of files.keys()) {
    if (OLD_HUGO_CONFIG.test(name) && /baseURL/.test((await read(name)) ?? "")) {
      return { generator: "hugo" };
    }
  }

  const config = hasJekyllConfig ? await read("_config.yml") : null;
  return { generator: "jekyll", ...jekyllSuggestions(jekyllConfigValues(config)) };
}

module.exports = { detectSite, jekyllConfigValues, jekyllSuggestions, JEKYLL_PERMALINK };
