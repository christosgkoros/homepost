import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { detectSite, jekyllConfigValues, jekyllSuggestions } = require("./siteDetection");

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

describe("detectSite", () => {
  it("suggests Jekyll for a root _config.yml, with its baseurl and url", async () => {
    const repo = reader({
      "_config.yml": "baseurl: /myrepo\nurl: https://mona.github.io\n",
      "index.md": "# Hi",
    });
    expect(await detectSite(repo)).toEqual({
      generator: "jekyll",
      imageUrl: "/myrepo/assets/images",
      urlTemplate: "https://mona.github.io/myrepo/{yyyy}/{mm}/{dd}/{slug}.html",
    });
    expect(repo.readFile).toHaveBeenCalledWith("_config.yml");
    expect(repo.readFile).not.toHaveBeenCalledWith("index.md");
  });

  it("suggests Jekyll for a Gemfile that names jekyll", async () => {
    const gemfile = 'source "https://rubygems.org"\n\ngem "jekyll", "~> 4.3"\n';
    expect(await detectSite(reader({ Gemfile: gemfile }))).toEqual({ generator: "jekyll" });
    expect(await detectSite(reader({ Gemfile: 'gem "rails"\n# jekyll later\n' }))).toEqual({
      generator: "hugo",
    });
  });

  it.each([["hugo.toml"], ["hugo.yaml"], ["hugo.json"]])("suggests Hugo for %s", async (name) => {
    expect(await detectSite(reader({ [name]: "title = 'x'" }))).toEqual({ generator: "hugo" });
  });

  it("suggests Hugo when a Jekyll file sits next to a Hugo config", async () => {
    expect(await detectSite(reader({ "_config.yml": "", "hugo.toml": "" }))).toEqual({
      generator: "hugo",
    });
    const both = reader({
      "_config.yml": "url: https://x.example",
      "config.toml": 'baseURL = "/"',
    });
    expect(await detectSite(both)).toEqual({ generator: "hugo" });
  });

  it("counts config.* as Hugo only with a baseURL in it", async () => {
    const repo = reader({ "_config.yml": "", "config.yml": "theme: x" });
    expect((await detectSite(repo)).generator).toBe("jekyll");
  });

  it("suggests Hugo for a repo with neither, reading nothing", async () => {
    const repo = reader({ "README.md": "hi", "package.json": "{}" });
    expect(await detectSite(repo)).toEqual({ generator: "hugo" });
    expect(repo.readFile).not.toHaveBeenCalled();
  });

  it("skips files over 64 KB and folders without reading them", async () => {
    const big = reader({ "_config.yml": { size: 64 * 1024 + 1, text: "baseurl: /x" } });
    expect(await detectSite(big)).toEqual({ generator: "jekyll" });
    expect(big.readFile).not.toHaveBeenCalled();
    const gemfile = reader({ Gemfile: { size: 70000, text: 'gem "jekyll"' } });
    expect(await detectSite(gemfile)).toEqual({ generator: "hugo" });
    const folder = reader({ "_config.yml": { type: "dir", size: 0 } });
    expect(await detectSite(folder)).toEqual({ generator: "hugo" });
  });

  it("treats an unreadable file as missing, and rejects only when listing fails", async () => {
    const repo = reader({ "_config.yml": { size: 10, fail: true } });
    expect(await detectSite(repo)).toEqual({ generator: "jekyll" });
    expect(await detectSite(reader({ Gemfile: { size: 10, fail: true } }))).toEqual({
      generator: "hugo",
    });
    const broken = { listRoot: async () => Promise.reject(new Error("403")) };
    await expect(detectSite(broken)).rejects.toThrow("403");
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
