import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const {
  detectSite,
  jekyllConfigValues,
  jekyllSuggestions,
  hexoConfigValues,
  hexoSuggestions,
  hexoDeploysWithGit,
  zolaSuggestions,
} = require("./siteDetection");

describe("zolaSuggestions", () => {
  it("finds a tags taxonomy inline or in [[taxonomies]] tables, at the top level only", () => {
    const url = 'base_url = "https://z.example"\n';
    const withTags = [
      `${url}taxonomies = [{name="tags"}]`,
      `${url}taxonomies = [ { name = 'tags' } ]`,
      `${url}[[taxonomies]]\nname = "categories"\n[[taxonomies]]\nname = "tags"\nfeed = true\n`,
    ];
    for (const text of withTags) {
      expect(zolaSuggestions(text)).toEqual({ urlTemplate: "https://z.example/blog/{slug}/" });
    }
    const withoutTags = [
      `${url}taxonomies = [{ name = "categories" }]`,
      `${url}# taxonomies = [{ name = "tags" }]`,
      `${url}taxonomies = []\n[extra]\nmenu = [{ name = "tags" }]`,
      `${url}[[taxonomies]]\nname = "categories"\n[extra]\nname = "tags"\n`,
    ];
    for (const text of withoutTags) expect(zolaSuggestions(text).zolaNoTags).toBe(true);
  });

  it("pre-fills the post URL only from an https base_url the validators accept", () => {
    const tags = '\ntaxonomies = [{ name = "tags" }]';
    expect(zolaSuggestions(`base_url = "http://z.example"${tags}`)).toEqual({});
    expect(zolaSuggestions(`base_url = "https://z.example/a b"${tags}`)).toEqual({});
    expect(zolaSuggestions(`base_url = "https://z.example/{x}"${tags}`)).toEqual({});
    // base_url in a table isn't the site's
    expect(zolaSuggestions(`[extra]\nbase_url = "https://z.example"${tags}`)).toEqual({
      zolaNoTags: true,
    });
    expect(zolaSuggestions(`base_url = 'https://z.example/b/'${tags}`)).toEqual({
      urlTemplate: "https://z.example/b/blog/{slug}/",
    });
    // An unreadable config suggests nothing, not "no tags"
    expect(zolaSuggestions(null)).toEqual({});
  });
});

// A repo root: { name: text }, or { name: { size, text, fail } } for big or failing files
function reader(files) {
  const entry = (value) =>
    typeof value === "string" ? { text: value, size: value.length } : value;
  return {
    listRoot: vi.fn(async () =>
      Object.entries(files).map(([name, value]) => ({
        name,
        type: entry(value).type || "file",
        size: entry(value).size,
      })),
    ),
    readFile: vi.fn(async (name) => {
      const value = entry(files[name]);
      if (value.fail) throw new Error("GitHub GET failed: 500");
      return value.text;
    }),
  };
}

const HUGO = { generator: "hugo", detected: "hugo" };
const JEKYLL = { generator: "jekyll", detected: "jekyll" };
const NONE = { generator: "hugo", detected: null };
const ELEVENTY = { generator: "eleventy", detected: "eleventy" };
const pkg = (deps, field = "dependencies") => JSON.stringify({ [field]: deps });

describe("detectSite", () => {
  it("suggests Jekyll for a root _config.yml, with its baseurl and url", async () => {
    const repo = reader({
      "_config.yml": "baseurl: /myrepo\nurl: https://mona.github.io\n",
      "index.md": "# Hi",
    });
    expect(await detectSite(repo)).toEqual({
      ...JEKYLL,
      imageUrl: "/myrepo/assets/images",
      urlTemplate: "https://mona.github.io/myrepo/{yyyy}/{mm}/{dd}/{slug}.html",
    });
    expect(repo.readFile).toHaveBeenCalledWith("_config.yml");
    expect(repo.readFile).not.toHaveBeenCalledWith("index.md");
  });

  it("suggests Jekyll for a Gemfile that names jekyll", async () => {
    const gemfile = 'source "https://rubygems.org"\n\ngem "jekyll", "~> 4.3"\n';
    expect(await detectSite(reader({ Gemfile: gemfile }))).toEqual(JEKYLL);
    expect(await detectSite(reader({ Gemfile: 'gem "rails"\n# jekyll later\n' }))).toEqual(NONE);
  });

  it.each([["hugo.toml"], ["hugo.yaml"], ["hugo.json"]])("suggests Hugo for %s", async (name) => {
    expect(await detectSite(reader({ [name]: "title = 'x'" }))).toEqual(HUGO);
  });

  it("suggests Hugo when a Jekyll file sits next to a Hugo config", async () => {
    expect(await detectSite(reader({ "_config.yml": "", "hugo.toml": "" }))).toEqual(HUGO);
    const both = reader({
      "_config.yml": "url: https://x.example",
      "config.toml": 'baseURL = "/"',
    });
    expect(await detectSite(both)).toEqual(HUGO);
  });

  it("counts config.* as Hugo only with a baseURL in it", async () => {
    const repo = reader({ "_config.yml": "", "config.yml": "theme: x" });
    expect((await detectSite(repo)).generator).toBe("jekyll");
    expect(await detectSite(reader({ "config.yaml": "baseURL: /" }))).toEqual(HUGO);
  });

  it("suggests Hugo, detecting nothing, for a repo with no signal", async () => {
    const repo = reader({ "README.md": "hi", "package.json": pkg({ react: "1" }) });
    expect(await detectSite(repo)).toEqual(NONE);
    expect(repo.readFile).not.toHaveBeenCalledWith("README.md");
    expect(await detectSite(reader({}))).toEqual(NONE);
  });

  it("skips files over 64 KB and folders without reading them", async () => {
    const big = reader({ "_config.yml": { size: 64 * 1024 + 1, text: "baseurl: /x" } });
    expect(await detectSite(big)).toEqual(JEKYLL);
    expect(big.readFile).not.toHaveBeenCalled();
    const gemfile = reader({ Gemfile: { size: 70000, text: 'gem "jekyll"' } });
    expect(await detectSite(gemfile)).toEqual(NONE);
    const folder = reader({ "_config.yml": { type: "dir", size: 0 } });
    expect(await detectSite(folder)).toEqual(NONE);
  });

  it("treats an unreadable file as missing, and rejects only when listing fails", async () => {
    const repo = reader({ "_config.yml": { size: 10, fail: true } });
    expect(await detectSite(repo)).toEqual(JEKYLL);
    expect(await detectSite(reader({ Gemfile: { size: 10, fail: true } }))).toEqual(NONE);
    const broken = { listRoot: async () => Promise.reject(new Error("403")) };
    await expect(detectSite(broken)).rejects.toThrow("403");
  });

  it("detects Hexo, not Jekyll, from _config.yml with hexo in package.json", async () => {
    const hexo = {
      generator: "hexo",
      detected: "hexo",
      urlTemplate: "https://h.example/{yyyy}/{mm}/{dd}/{slug}/",
    };
    const config = "title: Blog\nurl: https://h.example\n";
    const deps = reader({ "_config.yml": config, "package.json": pkg({ hexo: "^7" }) });
    expect(await detectSite(deps)).toEqual(hexo);
    const dev = reader({
      "_config.yml": config,
      "package.json": pkg({ hexo: "^7" }, "devDependencies"),
    });
    expect(await detectSite(dev)).toEqual(hexo);
    // hexo without a _config.yml, or named only outside the dependencies, is not Hexo
    expect(await detectSite(reader({ "package.json": pkg({ hexo: "^7" }) }))).toEqual(NONE);
    const named = reader({ "_config.yml": "", "package.json": '{"name":"hexo"}' });
    expect((await detectSite(named)).detected).toBe("jekyll");
  });

  it("reads a Hexo site's permalink and hexo deploy from its _config.yml", async () => {
    const config = [
      "url: https://h.example/blog",
      "root: /blog/",
      "permalink: posts/:title.html",
      "deploy:",
      "  type: git",
      "  repo: git@github.com:mona/mona.github.io.git",
    ].join("\n");
    const repo = reader({ "_config.yml": config, "package.json": pkg({ hexo: "^7" }) });
    expect(await detectSite(repo)).toEqual({
      generator: "hexo",
      detected: "hexo",
      urlTemplate: "https://h.example/blog/posts/{slug}.html",
      hexoDeploys: true,
    });
    // Hexo's starter config: an http example.com url and an empty deploy type
    const starter =
      "url: http://example.com\npermalink: :year/:month/:day/:title/\ndeploy:\n  type: ''\n";
    const fresh = reader({ "_config.yml": starter, "package.json": pkg({ hexo: "^7" }) });
    expect(await detectSite(fresh)).toEqual({ generator: "hexo", detected: "hexo" });
  });

  it.each([
    "eleventy.config.js",
    "eleventy.config.mjs",
    "eleventy.config.cjs",
    "eleventy.config.ts",
    ".eleventy.js",
  ])("detects %s as Eleventy, which has its own preset", async (name) => {
    expect(await detectSite(reader({ [name]: "x" }))).toEqual(ELEVENTY);
  });

  it("detects @11ty/eleventy in package.json as Eleventy", async () => {
    expect(await detectSite(reader({ "package.json": pkg({ "@11ty/eleventy": "3" }) }))).toEqual(
      ELEVENTY,
    );
    const dev = reader({ "package.json": pkg({ "@11ty/eleventy": "3" }, "devDependencies") });
    expect(await detectSite(dev)).toEqual(ELEVENTY);
  });

  it.each([
    ['eleventyConfig.addPreprocessor("drafts", "*", (data) => {});', "double quotes"],
    ["eleventyConfig.addPreprocessor('drafts', '*', (data) => {});", "single quotes"],
    ['eleventyConfig.addPreprocessor(\n\t\t"drafts",\n\t\t"*",', "a line break"],
  ])("finds the base blog's drafts preprocessor in %j (%s)", async (text) => {
    expect(await detectSite(reader({ "eleventy.config.js": text }))).toEqual({
      ...ELEVENTY,
      siteSkipsDrafts: true,
    });
    expect(await detectSite(reader({ ".eleventy.js": text }))).toEqual({
      ...ELEVENTY,
      siteSkipsDrafts: true,
    });
  });

  it("finds no drafts in an Eleventy config without the preprocessor", async () => {
    for (const text of [
      "export default function (eleventyConfig) {}",
      'eleventyConfig.addPreprocessor("other", "*", () => {});',
      'addPreprocessor("drafts\', "*")',
    ]) {
      expect(await detectSite(reader({ "eleventy.config.mjs": text }))).toEqual(ELEVENTY);
    }
    // A config found only through package.json isn't read
    const onlyPackage = reader({ "package.json": pkg({ "@11ty/eleventy": "3" }) });
    expect(await detectSite(onlyPackage)).toEqual(ELEVENTY);
  });

  it("detects Astro, pre-filling the post URL from a plain site string only", async () => {
    const astro = { generator: "astro", detected: "astro" };
    for (const ext of ["mjs", "js", "ts", "mts", "cjs"]) {
      expect(await detectSite(reader({ [`astro.config.${ext}`]: "export default {}" }))).toEqual(
        astro,
      );
    }
    expect(await detectSite(reader({ "package.json": pkg({ astro: "5" }) }))).toEqual(astro);
    const detect = (site) =>
      detectSite(reader({ "astro.config.mjs": `export default defineConfig({\n\t${site}\n});` }));
    const urlTemplate = "https://example.com/blog/{slug}/";
    expect(await detect("site: 'https://example.com',")).toEqual({ ...astro, urlTemplate });
    expect(await detect('site: "https://example.com/",')).toEqual({ ...astro, urlTemplate });
    for (const site of [
      "site: SITE_URL,",
      "site: 'https://a.example' + base,",
      "site: `https://${h}`,",
    ]) {
      expect(await detect(site)).toEqual(astro);
    }
  });

  it.each([
    ["next.config.js", "nextjs"],
    ["next.config.mjs", "nextjs"],
    ["next.config.ts", "nextjs"],
    ["docusaurus.config.js", "docusaurus"],
    ["docusaurus.config.ts", "docusaurus"],
    ["pelicanconf.py", "pelican"],
  ])("detects %s as %s", async (name, detected) => {
    expect(await detectSite(reader({ [name]: "x" }))).toEqual({ generator: "other", detected });
  });

  it.each([
    ["next", "nextjs"],
    ["@docusaurus/core", "docusaurus"],
  ])("detects %s in package.json as %s", async (name, detected) => {
    const deps = reader({ "package.json": pkg({ [name]: "1" }) });
    expect(await detectSite(deps)).toEqual({ generator: "other", detected });
    const dev = reader({ "package.json": pkg({ [name]: "1" }, "devDependencies") });
    expect(await detectSite(dev)).toEqual({ generator: "other", detected });
  });

  it("detects Zola from zola.toml, with the post URL and tags taxonomy read from it", async () => {
    const tagged =
      'base_url = "https://z.example/"\ntaxonomies = [{ name = "tags", feed = true }]\n';
    expect(await detectSite(reader({ "zola.toml": tagged }))).toEqual({
      generator: "zola",
      detected: "zola",
      urlTemplate: "https://z.example/blog/{slug}/",
    });
    // No base_url and no taxonomies: nothing to pre-fill, and no tags
    expect(await detectSite(reader({ "zola.toml": "x" }))).toEqual({
      generator: "zola",
      detected: "zola",
      zolaNoTags: true,
    });
  });

  it("detects Zola from a root config.toml with base_url, and Hugo with baseURL", async () => {
    const zola = reader({ "config.toml": 'base_url = "https://z.example"\n[taxonomies]\n' });
    expect(await detectSite(zola)).toEqual({
      generator: "zola",
      detected: "zola",
      urlTemplate: "https://z.example/blog/{slug}/",
      zolaNoTags: true,
    });
    const tagged = reader({
      "config.toml": `base_url = "https://z.example/site"
taxonomies = [
  { name = "categories" },
  { name = "tags", paginate_by = 10 },
]

[markdown]
`,
    });
    expect(await detectSite(tagged)).toEqual({
      generator: "zola",
      detected: "zola",
      urlTemplate: "https://z.example/site/blog/{slug}/",
    });
    expect(await detectSite(reader({ "config.toml": 'baseURL = "/"' }))).toEqual(HUGO);
    expect(await detectSite(reader({ "config.yaml": "base_url: x" }))).toEqual(NONE);
  });

  it("lets a Hugo config beat every other signal", async () => {
    const everything = {
      "_config.yml": "",
      Gemfile: 'gem "jekyll"',
      "package.json": pkg({ hexo: "1", astro: "1", next: "1", "@11ty/eleventy": "1" }),
      "zola.toml": "",
      "pelicanconf.py": "",
      "astro.config.mjs": "",
      "docusaurus.config.js": "",
      ".eleventy.js": "",
    };
    expect(await detectSite(reader({ ...everything, "hugo.toml": "" }))).toEqual(HUGO);
    const old = reader({ ...everything, "config.toml": 'baseURL = "/"' });
    expect(await detectSite(old)).toEqual(HUGO);
  });

  it("counts a malformed or over-64 KB package.json as missing", async () => {
    const broken = reader({ "package.json": '{"dependencies": {"astro": "1"' });
    expect(await detectSite(broken)).toEqual(NONE);
    expect(await detectSite(reader({ "package.json": "null" }))).toEqual(NONE);
    const big = reader({ "package.json": { size: 64 * 1024 + 1, text: pkg({ astro: "1" }) } });
    expect(await detectSite(big)).toEqual(NONE);
    expect(big.readFile).not.toHaveBeenCalled();
    const hexo = reader({ "_config.yml": "", "package.json": "{ hexo" });
    expect((await detectSite(hexo)).detected).toBe("jekyll");
  });
});

describe("jekyllConfigValues", () => {
  it("reads quoted and unquoted top-level values, dropping comments", () => {
    expect(jekyllConfigValues('baseurl: "/blog" # project site\nurl: https://a.example\n')).toEqual(
      { baseurl: "/blog", url: "https://a.example" },
    );
    expect(jekyllConfigValues("baseurl: '/b#c'\r\nurl:   https://a.example   # x")).toEqual({
      baseurl: "/b#c",
      url: "https://a.example",
    });
    expect(jekyllConfigValues('baseurl: ""\nurl: # none')).toEqual({ baseurl: "", url: "" });
  });

  it("leaves out missing keys, indented keys and commented-out lines", () => {
    const text = [
      "title: Blog",
      "# baseurl: /old",
      "defaults:",
      "  url: https://nested.example",
      "  baseurl: /nested",
      "baseurl_other: /x",
    ].join("\n");
    expect(jekyllConfigValues(text)).toEqual({});
    expect(jekyllConfigValues(null)).toEqual({});
  });

  it("keeps the first of a repeated key and skips an unterminated quote", () => {
    expect(jekyllConfigValues("baseurl: /a\nbaseurl: /b")).toEqual({ baseurl: "/a" });
    expect(jekyllConfigValues('baseurl: "/a\nurl: "x" y')).toEqual({});
  });
});

describe("jekyllSuggestions", () => {
  it("pre-fills the photo URL prefix from baseurl and the post URL template from url", () => {
    expect(jekyllSuggestions({ baseurl: "/myrepo/", url: "https://mona.github.io/" })).toEqual({
      imageUrl: "/myrepo/assets/images",
      urlTemplate: "https://mona.github.io/myrepo/{yyyy}/{mm}/{dd}/{slug}.html",
    });
    expect(jekyllSuggestions({ url: "https://b.example" })).toEqual({
      urlTemplate: "https://b.example/{yyyy}/{mm}/{dd}/{slug}.html",
    });
    expect(jekyllSuggestions({ baseurl: "/" })).toEqual({});
    expect(jekyllSuggestions()).toEqual({});
  });

  it.each([
    [{ baseurl: "myrepo" }],
    [{ baseurl: "/a/../b" }],
    [{ baseurl: '/"><script>' }],
    [{ baseurl: "/a b" }],
    [{ baseurl: "/x".repeat(150) }],
  ])("rejects the hostile baseurl %j, and the url with it", (values) => {
    expect(jekyllSuggestions({ ...values, url: "https://b.example" })).toEqual({});
  });

  it.each([
    ["http://b.example"],
    ["javascript:alert(1)"],
    ["https://b.example/path"],
    ["https://user:pw@b.example"],
    ["https://b.example/{evil}"],
    ["https://{slug}.example"],
    ["https://b.example?x=1"],
    ["https://"],
  ])("rejects the hostile url %j", (url) => {
    expect(jekyllSuggestions({ url })).toEqual({});
  });
});

describe("hexoConfigValues", () => {
  it("reads the top-level url, root and permalink, ignoring indented keys", () => {
    const text = [
      "url: https://h.example # site",
      "root: '/blog/'",
      'permalink: ":year/:title/"',
      "theme_config:",
      "  url: https://nested.example",
      "  permalink: :category/:title/",
      "# root: /old/",
    ].join("\n");
    expect(hexoConfigValues(text)).toEqual({
      url: "https://h.example",
      root: "/blog/",
      permalink: ":year/:title/",
    });
    expect(hexoConfigValues("theme:\n  root: /x/\n")).toEqual({});
  });
});

describe("hexoSuggestions", () => {
  const url = "https://h.example";

  it.each([
    [{ url }, "https://h.example/{yyyy}/{mm}/{dd}/{slug}/"],
    [{ url: `${url}/`, root: "/" }, "https://h.example/{yyyy}/{mm}/{dd}/{slug}/"],
    [{ url, permalink: ":year/:month/:title.html" }, "https://h.example/{yyyy}/{mm}/{slug}.html"],
    [{ url, permalink: "/posts/:name/" }, "https://h.example/posts/{slug}/"],
    [{ url, root: "/blog/" }, "https://h.example/blog/{yyyy}/{mm}/{dd}/{slug}/"],
    [{ url: `${url}/blog`, root: "/blog/" }, "https://h.example/blog/{yyyy}/{mm}/{dd}/{slug}/"],
    [{ url: `${url}/blog/` }, "https://h.example/blog/{yyyy}/{mm}/{dd}/{slug}/"],
    [{ url, root: "blog", permalink: ":title/" }, "https://h.example/blog/{slug}/"],
  ])("builds the post URL template from %j", (values, urlTemplate) => {
    expect(hexoSuggestions(values)).toEqual({ urlTemplate });
  });

  it.each([
    [":year/:i_month/:title/"],
    [":category/:title/"],
    [":year/:post_title/"],
    [":id/"],
    [":hash/"],
    ["{evil}/:title/"],
    ['"><script>/:title/'],
  ])("pre-fills nothing for the permalink %j", (permalink) => {
    expect(hexoSuggestions({ url, permalink })).toEqual({});
  });

  it.each([
    [{}],
    [{ url: "http://example.com" }],
    [{ url: "https://user:pw@h.example" }],
    [{ url: "https://h.example/a b" }],
    [{ url: "https://h.example?x=1" }],
    [{ url, root: '/"><script>/' }],
  ])("pre-fills nothing for %j", (values) => {
    expect(hexoSuggestions(values)).toEqual({});
  });
});

describe("hexoDeploysWithGit", () => {
  it("finds type: git in a top-level deploy mapping or list", () => {
    expect(hexoDeploysWithGit("deploy:\n  type: git\n  repo: x\n")).toBe(true);
    expect(hexoDeploysWithGit('deploy: # push\n\n  # first\n  repo: x\n  type: "git"\n')).toBe(
      true,
    );
    expect(hexoDeploysWithGit("deploy:\n  - type: heroku\n  - type: git\n")).toBe(true);
    expect(hexoDeploysWithGit("deploy:\r\n\ttype: git\r\n")).toBe(true);
  });

  it("ignores other deploy types, indented deploy keys and nested type keys", () => {
    expect(hexoDeploysWithGit("deploy:\n  type: ''\n")).toBe(false);
    expect(hexoDeploysWithGit("deploy:\n  type: heroku\n")).toBe(false);
    expect(hexoDeploysWithGit("theme:\n  deploy:\n    type: git\n")).toBe(false);
    expect(hexoDeploysWithGit("deploy:\n  repo:\n    type: git\n")).toBe(false);
    expect(hexoDeploysWithGit("deploy:\ntype: git\n")).toBe(false);
    expect(hexoDeploysWithGit("deploy: git\n")).toBe(false);
    expect(hexoDeploysWithGit("# deploy:\n#   type: git\n")).toBe(false);
    expect(hexoDeploysWithGit(null)).toBe(false);
  });
});
