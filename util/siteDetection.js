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

const configLines = (text) => String(text ?? "").split(/\r?\n/);

// The top-level scalars named in keys of a _config.yml, read line by line (no YAML parser):
// indented keys belong to some other mapping and are skipped. Missing keys are left out.
function configValues(text, keys) {
  const values = {};
  for (const line of configLines(text)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trimEnd();
    if (!keys.includes(key) || Object.hasOwn(values, key)) continue;
    const value = yamlScalar(line.slice(colon + 1));
    if (value !== null) values[key] = value;
  }
  return values;
}

// The lines of a top-level mapping (key: with nothing after it), up to the next top-level line,
// blank lines and comments skipped; null when there is none
function configBlock(text, key) {
  const lines = configLines(text);
  const start = lines.findIndex((line) => {
    const colon = line.indexOf(":");
    return (
      colon !== -1 && line.slice(0, colon).trimEnd() === key && !yamlScalar(line.slice(colon + 1))
    );
  });
  if (start === -1) return null;
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || /^[ \t]*#/.test(line)) continue;
    if (!/^[ \t]/.test(line)) break;
    block.push(line);
  }
  return block;
}

const jekyllConfigValues = (text) => configValues(text, ["baseurl", "url"]);
const hexoConfigValues = (text) => configValues(text, ["url", "root", "permalink"]);

// What a _config.yml's baseurl and url pre-fill, each only if the existing validators accept it:
// { imageUrl, urlTemplate }, either left out. A baseurl that fails drops the url as well.
/** @param {{ baseurl?: string, url?: string }} [values] */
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

// Hexo's default permalink, and the permalink tokens Homepost can fill: :title and :name are the
// post's file name, which is {slug} with Hexo's {slug}.md layout
const HEXO_PERMALINK = ":year/:month/:day/:title/";
const HEXO_TOKENS = { year: "{yyyy}", month: "{mm}", day: "{dd}", title: "{slug}", name: "{slug}" };

// What a Hexo _config.yml's url, root and permalink pre-fill: { urlTemplate }, or {} when the url
// isn't https, the permalink has another token, a path has other than plain characters or the
// result fails urlTemplateError. Hexo links a post at url's origin + root + its permalink; a root
// of / (or none) keeps url's own path, the subdirectory Hexo's docs put in both.
/** @param {{ url?: string, root?: string, permalink?: string }} [values] */
function hexoSuggestions({ url, root, permalink } = {}) {
  const site = /^(https:\/\/[^/?#{}\s]+)(\/[\w.~/-]*)?$/.exec(trimTrailingSlashes(url ?? ""));
  if (!site) return {};
  const rootPath = trimTrailingSlashes(root ?? "").replace(/^\/*/, "/");
  if (!/^\/[\w.~/-]*$/.test(rootPath)) return {};
  const base = rootPath === "/" ? trimTrailingSlashes(site[2] || "") : rootPath;
  let unsupported = false;
  const path = (permalink || HEXO_PERMALINK).replace(/^\/+/, "").replace(/:(\w+)/g, (_, token) => {
    if (!Object.hasOwn(HEXO_TOKENS, token)) unsupported = true;
    return HEXO_TOKENS[token] ?? "";
  });
  if (unsupported || !/^[\w.~/{}-]*$/.test(path)) return {};
  const urlTemplate = `${site[1]}${base}/${path}`;
  return urlTemplateError(urlTemplate) ? {} : { urlTemplate };
}

// Whether a _config.yml has a top-level deploy: mapping (or list) with type: git, so the site is
// built and pushed from a computer with hexo deploy. Only its first-level keys count.
function hexoDeploysWithGit(text) {
  const block = configBlock(text, "deploy");
  if (!block?.length) return false;
  const indent = /^[ \t]*/.exec(block[0])[0];
  return block.some((line) => {
    const match = /^([ \t]*)(?:-[ \t]+)?type[ \t]*:(.*)$/.exec(line);
    return match?.[1] === indent && yamlScalar(match[2]) === "git";
  });
}

// Zola's config.toml (or zola.toml), read line by line (no TOML parser). Top-level keys come
// before the first [table] header.
const TABLE_HEADER = /^[ \t]*\[/;
const TAGS_TAXONOMY = /\bname[ \t]*=[ \t]*(["'])tags\1/;
function zolaTopLevel(text) {
  const lines = configLines(text);
  const first = lines.findIndex((line) => TABLE_HEADER.test(line));
  return (first === -1 ? lines : lines.slice(0, first)).join("\n");
}

// Whether the config defines a tags taxonomy: taxonomies = [{ name = "tags", ... }] at the top
// level, over one or more lines, or a [[taxonomies]] table with name = "tags"
function zolaHasTagsTaxonomy(text) {
  const inline = /^[ \t]*taxonomies[ \t]*=[ \t]*\[([^\]]*)\]/m.exec(zolaTopLevel(text));
  if (inline && TAGS_TAXONOMY.test(inline[1])) return true;
  let inTaxonomy = false;
  for (const line of configLines(text)) {
    if (TABLE_HEADER.test(line)) inTaxonomy = /^[ \t]*\[\[[ \t]*taxonomies[ \t]*\]\]/.test(line);
    else if (inTaxonomy && /^[ \t]*name[ \t]*=[ \t]*(["'])tags\1/.test(line)) return true;
  }
  return false;
}

// What a Zola config pre-fills: { urlTemplate } from base_url + /blog/{slug}/ (the default
// content/blog section with {slug}.md pages) when urlTemplateError accepts it, and
// zolaNoTags: true when it defines no tags taxonomy. A config that couldn't be read gives {}.
function zolaSuggestions(text) {
  if (typeof text !== "string") return {};
  const suggestions = {};
  const match = /^[ \t]*base_url[ \t]*=[ \t]*(["'])([^"'\n]*)\1/m.exec(zolaTopLevel(text));
  const base = trimTrailingSlashes(match?.[2] ?? "");
  // An https origin with an optional plain path: no query, placeholders or spaces of its own
  if (/^https:\/\/[^/?#{}\s]+(\/[\w.~/-]*)?$/.test(base)) {
    const urlTemplate = `${base}/blog/{slug}/`;
    if (!urlTemplateError(urlTemplate)) suggestions.urlTemplate = urlTemplate;
  }
  if (!zolaHasTagsTaxonomy(text)) suggestions.zolaNoTags = true;
  return suggestions;
}

// What an astro.config.* pre-fills: { urlTemplate } from a plain site: "https://…" string (single
// or double quotes) + /blog/{slug}/, the blog template's post URLs, when urlTemplateError accepts
// it. Nothing is evaluated: a site built from a variable or an expression gives {}.
function astroSuggestions(text) {
  const match = /^[ \t]*site[ \t]*:[ \t]*(["'])([^"'\n]*)\1[ \t]*(?:,[ \t]*)?(?:\/\/.*)?$/m.exec(
    String(text ?? ""),
  );
  const base = trimTrailingSlashes(match?.[2] ?? "");
  if (!/^https:\/\/[^/?#{}\s]+(\/[\w.~/-]*)?$/.test(base)) return {};
  const urlTemplate = `${base}/blog/{slug}/`;
  return urlTemplateError(urlTemplate) ? {} : { urlTemplate };
}

// The names in package.json dependencies and devDependencies; a file that fails to parse is none
function packageNames(text) {
  try {
    const pkg = JSON.parse(text);
    const names = (field) =>
      pkg?.[field] && typeof pkg[field] === "object" ? Object.keys(pkg[field]) : [];
    return new Set([...names("dependencies"), ...names("devDependencies")]);
  } catch {
    return new Set();
  }
}

// Root config files, and package.json dependencies, of the JavaScript and Python generators.
// generator is the /settings value to pick: its own preset, or other for those with none.
const configFiles = (base, exts) => exts.map((ext) => `${base}.${ext}`);
const ELEVENTY_CONFIGS = [
  ...configFiles("eleventy.config", ["js", "mjs", "cjs", "ts"]),
  ".eleventy.js",
];
const ASTRO_CONFIGS = configFiles("astro.config", ["mjs", "js", "ts", "mts", "cjs"]);
// eleventy-base-blog's drafts preprocessor, which leaves out draft: true pages in production
const DRAFTS_PREPROCESSOR = /addPreprocessor\(\s*(["'])drafts\1/;
const OTHER_SIGNALS = [
  {
    detected: "eleventy",
    generator: "eleventy",
    files: ELEVENTY_CONFIGS,
    packages: ["@11ty/eleventy"],
  },
  { detected: "astro", generator: "astro", files: ASTRO_CONFIGS, packages: ["astro"] },
  {
    detected: "docusaurus",
    files: configFiles("docusaurus.config", ["js", "ts"]),
    packages: ["@docusaurus/core"],
  },
  {
    detected: "nextjs",
    files: configFiles("next.config", ["js", "mjs", "ts"]),
    packages: ["next"],
  },
  { detected: "pelican", files: ["pelicanconf.py"], packages: [] },
];

// reader is { listRoot, readFile } (util/githubApp.js repoReader): { generator, detected,
// imageUrl?, urlTemplate?, siteSkipsDrafts?, hexoDeploys?, zolaNoTags? }. siteSkipsDrafts is true
// for an Eleventy site whose config adds the base blog's drafts preprocessor, hexoDeploys for a
// Hexo site deployed with hexo deploy, zolaNoTags for a Zola site with no tags taxonomy. detected
// is what the repo looks like (hugo, jekyll, hexo, eleventy, astro, zola, nextjs, docusaurus,
// pelican), or null for nothing, which suggests Hugo. generator is the /settings value to pick:
// hugo, jekyll, eleventy, hexo, zola, astro, or other for the rest. A Hugo config
// wins over everything. Files over 64 KB and files that fail to read count as missing. Only a failing
// listRoot rejects.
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

  const hugo = { generator: "hugo", detected: "hugo" };
  if (HUGO_CONFIGS.some((name) => files.has(name))) return hugo;
  // Zola's config: zola.toml, or a config.toml with base_url. Its text, or null if unreadable.
  let zolaConfig = files.has("zola.toml");
  let zolaText = null;
  for (const name of files.keys()) {
    if (!OLD_HUGO_CONFIG.test(name)) continue;
    const text = (await read(name)) ?? "";
    if (/baseURL/.test(text)) return hugo;
    if (name === "config.toml" && /^[ \t]*base_url[ \t]*=/m.test(text)) {
      zolaConfig = true;
      zolaText = text;
    }
  }

  const packages = files.has("package.json") ? packageNames(await read("package.json")) : new Set();
  const hasJekyllConfig = files.has("_config.yml");
  if (hasJekyllConfig && packages.has("hexo")) {
    const config = await read("_config.yml");
    return {
      generator: "hexo",
      detected: "hexo",
      ...hexoSuggestions(hexoConfigValues(config)),
      ...(hexoDeploysWithGit(config) ? { hexoDeploys: true } : {}),
    };
  }
  if (hasJekyllConfig || GEMFILE_JEKYLL.test((await read("Gemfile")) ?? "")) {
    const config = hasJekyllConfig ? await read("_config.yml") : null;
    return {
      generator: "jekyll",
      detected: "jekyll",
      ...jekyllSuggestions(jekyllConfigValues(config)),
    };
  }
  if (zolaConfig) {
    const text = files.has("zola.toml") ? await read("zola.toml") : zolaText;
    return { generator: "zola", detected: "zola", ...zolaSuggestions(text) };
  }
  const other = OTHER_SIGNALS.find(
    (site) =>
      site.files.some((name) => files.has(name)) ||
      site.packages.some((name) => packages.has(name)),
  );
  if (other?.detected === "eleventy") {
    return {
      generator: "eleventy",
      detected: "eleventy",
      ...((await eleventySkipsDrafts(files, read)) ? { siteSkipsDrafts: true } : {}),
    };
  }
  if (other?.detected === "astro") {
    const config = ASTRO_CONFIGS.find((name) => files.has(name));
    return {
      generator: "astro",
      detected: "astro",
      ...(config ? astroSuggestions(await read(config)) : {}),
    };
  }
  return other
    ? { generator: other.generator || "other", detected: other.detected }
    : { generator: "hugo", detected: null };
}

// Whether a root Eleventy config adds the base blog's drafts preprocessor. Only that test is
// made; nothing else from the file is read or kept.
async function eleventySkipsDrafts(files, read) {
  for (const name of ELEVENTY_CONFIGS) {
    if (files.has(name) && DRAFTS_PREPROCESSOR.test((await read(name)) ?? "")) return true;
  }
  return false;
}

module.exports = {
  detectSite,
  jekyllConfigValues,
  jekyllSuggestions,
  hexoConfigValues,
  hexoSuggestions,
  hexoDeploysWithGit,
  zolaSuggestions,
};
