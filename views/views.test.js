import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const pug = require("pug");
const express = require("express");
const request = require("supertest");

const views = import.meta.dirname;
const render = (name, locals = {}) => pug.renderFile(path.join(views, `${name}.pug`), locals);

const { commitInfo } = require("../util/version");
const { sampleNoteFile } = require("../util/hugo");

const user = { login: "octocat", avatarUrl: "https://example.com/me.png" };

const OTHER_SITES_URL = "https://github.com/christosgkoros/homepost/blob/main/docs/other-sites.md";
// Every generator with a preset on main, in the order the copy names them
const PRESETS = ["Hugo", "Jekyll", "Eleventy (Build Awesome)", "Hexo", "Zola", "Astro"];
const OTHER_SITES_LINK = `<a href="${OTHER_SITES_URL}">other Markdown sites</a>`;

// Each preset appears, and Eleventy's first mention on the page names Build Awesome
const expectNamesPresets = (text) => {
  for (const name of PRESETS) expect(text).toContain(name);
  expect(text.indexOf("Eleventy")).toBe(text.indexOf("Eleventy (Build Awesome)"));
};

describe("footer", () => {
  const sha = "14215ca0123456789abcdef0123456789abcdef0";

  it("links the short commit SHA when it is valid", () => {
    const html = render("login", { commit: commitInfo(sha) });
    expect(html).toContain('<footer class="site-footer">');
    expect(html).toContain(
      `<a href="https://github.com/christosgkoros/homepost/commit/${sha}" title="${sha}"><code>14215ca</code></a>`,
    );
  });

  const securityLink =
    '<a href="https://github.com/christosgkoros/homepost/blob/main/SECURITY.md">Security</a>';

  it("always links SECURITY.md, signed in or not", () => {
    expect(render("login", {})).toContain(securityLink);
    expect(render("index", { user, note: "", title: "", tags: "" })).toContain(securityLink);
    expect(render("login", { commit: commitInfo(sha) })).toContain(
      `<footer class="site-footer">${securityLink} · ${privacyLink} · ${termsLink} · <a href="https://github.com/christosgkoros/homepost/commit/${sha}"`,
    );
  });

  const privacyLink = '<a href="/privacy">Privacy</a>';
  const termsLink = '<a href="/terms">Terms</a>';

  it("links the terms next to Privacy on every page, signed in or not", () => {
    expect(render("login", {})).toContain(`${privacyLink} · ${termsLink}`);
    expect(render("index", { user, note: "", title: "", tags: "" })).toContain(
      `${privacyLink} · ${termsLink}`,
    );
    expect(render("terms", {})).toContain(`${privacyLink} · ${termsLink}`);
  });

  it("links the privacy page next to Source and Security on every page", () => {
    expect(render("login", {})).toContain(`${securityLink} · ${privacyLink}`);
    expect(render("index", { user, note: "", title: "", tags: "" })).toContain(privacyLink);
    const sourceUrl = "https://github.com/christosgkoros/homepost";
    expect(render("landing", { sourceUrl })).toContain(
      `<a href="${sourceUrl}">Source on GitHub</a> · ${securityLink} · ${privacyLink}`,
    );
  });

  it("shows no commit link without a SHA", () => {
    expect(render("login", { commit: commitInfo("") })).not.toContain("/commit/");
    expect(render("index", { user, note: "", title: "", tags: "" })).not.toContain("/commit/");
  });

  it("shows no commit link for a bad value", () => {
    const html = render("login", { commit: commitInfo('"><script>alert(1)</script>') });
    expect(html).not.toContain("/commit/");
    expect(html).not.toContain("<script>alert");
  });
});

describe("login", () => {
  it("leads with the blog, not AI", () => {
    const html = render("login", {});
    expect(html).toContain(
      '<p class="lede">Post from your phone to your own blog, then to Mastodon and Bluesky.</p>',
    );
    expect(html).toContain("one repository only: the blog you publish notes to.");
    expect(html).not.toContain("AI");
    expect(html).toContain('href="/auth/github"');
  });

  it("names every preset and links the other Markdown sites", () => {
    const html = render("login", {});
    expect(html).toContain(
      `<p class="muted">For Hugo, Jekyll, Eleventy (Build Awesome), Hexo, Zola and Astro sites, and ${OTHER_SITES_LINK}.</p>`,
    );
    expectNamesPresets(html);
    expect(html).not.toContain("Hugo or Jekyll");
  });
});

describe("setup-content", () => {
  it("names Hugo's content and Jekyll's _posts", () => {
    const html = render("setup-content", { repoFullName: "mona/blog", value: "content" });
    expect(html).toContain("content for a Hugo site, _posts for a Jekyll one");
    expect(html).toContain("Hugo keeps pages in content");
    expect(html).toContain("Jekyll keeps posts in _posts.");
    expect(html).not.toContain("docs/other-sites.md");
  });

  it("links the recipes for other sites from a detection notice", () => {
    const html = render("setup-content", {
      repoFullName: "mona/blog",
      value: "content",
      generator: "other",
      detectedSite: { label: "Pelican", reason: "Pelican uses its own metadata lines." },
      issuesUrl: "https://github.com/christosgkoros/homepost/issues",
    });
    expect(html).toContain(
      `See <a href="${OTHER_SITES_URL}" rel="noopener noreferrer" target="_blank">which sites work in Other mode</a>.`,
    );
  });
});

describe("settings", () => {
  const settingsFor = (generator) =>
    render("settings", {
      values: { generator, contentDir: "content", pathTemplate: "{slug}.md" },
      generators: [],
      pathLayouts: [],
      dateKeys: ["date"],
      tagsKeys: ["tags"],
      descriptionKeys: [],
    });

  it("links the recipes for other sites when Other is picked", () => {
    expect(settingsFor("other")).toContain(
      `<a href="${OTHER_SITES_URL}" rel="noopener noreferrer" target="_blank">recipes for other sites</a>`,
    );
  });

  it("doesn't link them for Hugo or Jekyll", () => {
    expect(settingsFor("hugo")).not.toContain(OTHER_SITES_URL);
    expect(settingsFor("jekyll")).not.toContain(OTHER_SITES_URL);
  });

  it("offers every preset, Eleventy as Build Awesome first, and names it in its advice", () => {
    const { GENERATORS } = require("../util/publishing");
    const html = render("settings", {
      values: { generator: "eleventy", contentDir: "content/blog", pathTemplate: "{slug}.md" },
      generators: GENERATORS,
      pathLayouts: [],
      dateKeys: ["date"],
      tagsKeys: ["tags"],
      descriptionKeys: [],
    });
    expectNamesPresets(html);
    expect(html).toContain("Other Markdown site");
    expect(html).toContain("as the Eleventy base blog's content/blog/blog.11tydata.js does.");
  });
});

describe("landing", () => {
  it("has its sections in order and the source link in the footer", () => {
    const sourceUrl = "https://github.com/christosgkoros/homepost";
    const html = render("landing", {
      sourceUrl,
      securityUrl: `${sourceUrl}/blob/main/SECURITY.md`,
    });
    const order = [
      "<h1>Post from your phone to your own blog, then to Mastodon and Bluesky.</h1>",
      "<h2>How it works</h2>",
      "<h2>It's just a Markdown file</h2>",
      "<h2>Why Homepost</h2>",
      "<h2>What it can access</h2>",
      "<h2>What you need</h2>",
      "<h2>FAQ</h2>",
      '<footer class="site-footer">',
    ].map((marker) => html.indexOf(marker));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain(`<a href="${sourceUrl}">Source on GitHub</a> · `);
    expect(html).toContain(`<a href="${sourceUrl}#readme">README</a>`);
    expect(html).not.toContain("<script");
  });

  describe("demo video", () => {
    const demo = {
      mp4: "/videos/demo.mp4?v=aaa",
      webm: "/videos/demo.webm?v=bbb",
      poster: "/videos/demo-poster.jpg?v=ccc",
    };
    const page = render("landing", { demo });
    // id="demo" is where the README's storyboard links to (https://homepost.site/#demo)
    const OPEN = '<figure class="landing-demo" id="demo">';
    const figure = () => {
      const from = page.indexOf(OPEN);
      expect(from).toBeGreaterThanOrEqual(0);
      return page.slice(from, page.indexOf("</figure>", from));
    };

    it("is the page's #demo", () => {
      expect(page.match(/ id="demo"/g)).toHaveLength(1);
      expect(page).toContain(OPEN);
    });

    it("shares How it works with the steps, the video first", () => {
      const section = page.slice(
        page.indexOf("<h2>How it works</h2>"),
        page.indexOf("<h2>It's just a Markdown file</h2>"),
      );
      expect(section).toMatch(
        /^<h2>How it works<\/h2><div class="how-it-works landing-wide has-demo"><figure class="landing-demo" id="demo">/,
      );
      expect(section.indexOf("</figure>")).toBeLessThan(
        section.indexOf('<ol class="landing-steps">'),
      );
    });

    it("gives the steps the video's timestamps: Write, then Publish to the end", () => {
      const steps = [...page.matchAll(/<li class="landing-card"([^>]*)>.*?<h3>([^<]+)<\/h3>/g)]
        .slice(0, 3)
        .map(([, attrs, title]) => [title, attrs]);
      expect(steps).toEqual([
        ["Connect your blog", ""],
        ["Write", ' data-from="0" data-to="6.8"'],
        ["Publish", ' data-from="6.8"'],
      ]);
      // No step starts highlighted: without JavaScript they all look the same
      expect(page).not.toContain("is-current");
    });

    it("has a pause/play button, hidden until landing.js shows it", () => {
      const button = figure().match(/<button[^>]*>/)[0];
      expect(button).toBe(
        '<button class="demo-toggle" type="button" aria-label="Play demo" hidden data-demo-toggle>',
      );
      // Over the video, in its frame
      expect(figure()).toMatch(/<div class="demo-frame"><video[^]*<\/video><button/);
    });

    it("has the MP4 and WebM sources, the poster and preload=metadata, and no autoplay", () => {
      const video = figure().match(/<video[^>]*>/)[0];
      for (const attr of ["muted", "loop", "playsinline", "controls"]) {
        expect(video).toMatch(new RegExp(` ${attr}[ >]`));
      }
      expect(video).toContain('preload="metadata"');
      expect(video).toContain(`poster="${demo.poster}"`);
      expect(video).not.toContain("autoplay");
      // The files' own size: a 540×675 stage rendered at 2×, 4:5, so the layout doesn't shift
      const [, width, height] = video.match(/ width="(\d+)" height="(\d+)"/).map(Number);
      expect([width, height]).toEqual([1080, 1350]);
      expect(width / height).toBe(4 / 5);
      expect(figure()).toContain(
        `<source src="${demo.mp4}" type="video/mp4"><source src="${demo.webm}" type="video/webm"></video>`,
      );
    });

    it("has a visible caption and a description of what happens in it", () => {
      expect(figure()).toContain(
        "<figcaption>Write a note, publish it, and see where it goes: your repository, your site, Mastodon and Bluesky.",
      );
      expect(figure()).toContain('aria-describedby="demo-description"');
      const description = figure().match(
        /<span class="visually-hidden" id="demo-description">([^<]+)<\/span>/,
      )[1];
      for (const step of [
        "Finally fixed the squeaky gate.",
        "home and diy",
        "Publish",
        "Mastodon and Bluesky",
        "Markdown file in the repository yourname/blog",
        "yourname.example",
        // The video's own captions, in order
        "it's a Markdown file in your repo",
        "Your site rebuilds as usual",
        "Shared with a link back",
      ]) {
        expect(description).toContain(step);
      }
    });

    it("loads only landing.js, deferred", () => {
      expect(page.match(/<script[^>]*>/gi)).toEqual([
        '<script src="/javascripts/landing.js" defer>',
      ]);
    });
  });

  const html = render("landing", { bodyClass: "landing-page" });

  it("has a top bar with the Homepost mark and a Sign in link", () => {
    const topbar = html.slice(html.indexOf('<header class="topbar">'), html.indexOf("</header>"));
    expect(topbar).toContain('<a class="brand" href="/"><img src="/favicon-32x32.png"');
    expect(topbar).toContain("<span>Homepost</span>");
    expect(topbar).toContain('<a class="link-button" href="/login">Sign in</a>');
    expect(topbar).not.toContain("Sign out");
  });

  it("leads the hero with the GitHub button, a How it works link and the fine print", () => {
    const hero = html.slice(
      html.indexOf('<section class="landing-hero">'),
      html.indexOf("</section>"),
    );
    expect(hero).toMatch(/href="\/auth\/github".*href="#how-it-works">How it works<\/a>/s);
    expect(hero).toContain("Free and open source. No app to install.");
  });

  it("names every preset in the hero, Eleventy as Build Awesome, and links the other sites", () => {
    const hero = html.slice(
      html.indexOf('<section class="landing-hero">'),
      html.indexOf("</section>"),
    );
    expect(hero).toContain(
      `It works with Hugo, Jekyll, Eleventy (Build Awesome), Hexo, Zola and Astro, and with ${OTHER_SITES_LINK}.</p>`,
    );
    const body = html.slice(html.indexOf("<body"));
    expectNamesPresets(body);
    expect(html).not.toContain("Hugo or Jekyll");
  });

  it("hides the hero picture from screen readers and draws it without images", () => {
    expect(html).toContain('<div class="hero-art" aria-hidden="true">');
    const art = html.slice(html.indexOf('class="hero-art"'), html.indexOf("</section>"));
    expect(art).toContain("yourname.example");
    expect(art).toContain("Mastodon");
    expect(art).toContain("Bluesky");
    expect(art).not.toContain("<img");
    expect(art).not.toContain("@");
  });

  it("draws the note as a Markdown file in your repository, with the generators named", () => {
    const art = html.slice(html.indexOf('class="hero-art"'), html.indexOf("</section>"));
    const file = between(art, '<div class="hero-file">', '<p class="hero-build">');
    const text = (markup) => markup.replace(/<[^>]+>/g, "");
    // The path and front matter are the landing sample's, which is what publishNote writes
    const sample = sampleNoteFile();
    expect(text(between(file, '<p class="hero-path">', "</p>"))).toBe(
      `yourname/blog › ${sample.path}`,
    );
    expect(file).toContain("content/<wbr>2026/<wbr>05/<wbr>12/<wbr>");
    expect(sample.content).toContain('title = "Squeaky gate fixed"');
    expect(file).toContain('<p>title = "Squeaky gate fixed"</p>');
    expect(file).toContain('<p>tags = ["home", "diy"]</p>');
    expect(file.match(/<p class="hero-fm">\+\+\+<\/p>/g)).toHaveLength(2);
    expect(file).toContain(
      '<p class="hero-body">Finally fixed the squeaky gate. Two screws and a bit of oil.</p>',
    );
    expect(file).toContain('<p class="hero-generators">Hugo · Jekyll · Eleventy · Astro</p>');
    expect(art).toContain('<p class="hero-build">Your site rebuilds as usual</p>');
    expect(art).not.toContain("hero-site");
  });

  // The markup from start up to the first end after it
  const between = (page, start, end) => {
    const from = page.indexOf(start);
    expect(from).toBeGreaterThanOrEqual(0);
    return page.slice(from, page.indexOf(end, from));
  };

  it("shows the three steps as cards with their text", () => {
    const steps = between(html, '<ol class="landing-steps', "</ol>");
    expect(steps.match(/<li class="landing-card"[ >]/g)).toHaveLength(3);
    // Without the demo there is no video column
    expect(html).toContain('<div class="how-it-works landing-wide"><ol class="landing-steps">');
    for (const title of ["Connect your blog", "Write", "Publish"]) {
      expect(steps).toContain(`<h3>${title}</h3>`);
    }
    expect(steps).toContain(
      "<p>Install the GitHub App on the one repository that holds your blog.</p>",
    );
    expect(steps).toContain("<p>A short note, from any browser, your phone included.</p>");
    expect(steps).toContain("shared on Mastodon and Bluesky with a link back.</p>");
  });

  it("shows the sample file exactly as util/hugo.js writes it", () => {
    const sample = sampleNoteFile();
    const page = render("landing", { sample });
    const escape = (text) =>
      text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    expect(page).toContain("<h2>It's just a Markdown file</h2>");
    expect(page).toContain(
      `<figcaption class="file-card-head" tabindex="0"><code>${escape(sample.path)}</code>`,
    );
    expect(page).toContain(
      `<pre class="file-card-body" tabindex="0"><code>${escape(sample.content)}</code></pre>`,
    );
    expect(page).toContain("they stay there if you stop using Homepost.</p>");
  });

  it("shows the four reasons as cards", () => {
    const grid = between(html, '<ul class="landing-grid', "</ul>");
    expect(grid.match(/<li class="landing-card">/g)).toHaveLength(4);
    for (const title of [
      "Your site first",
      "Nothing to install",
      "Nothing locked in",
      "Free and open source",
    ]) {
      expect(grid).toContain(`<h3>${title}</h3>`);
    }
    expect(grid).toContain("<p>Licensed under AGPL-3.0, and you can host it yourself.</p>");
  });

  it("keeps the access rows' claims, a mark per service and the SECURITY.md link", () => {
    const securityUrl = "https://example.com/SECURITY.md";
    const page = render("landing", { securityUrl });
    const panel = between(page, '<ul class="access-panel">', "</ul>");
    expect(panel.match(/<li><svg class="icon"/g)).toHaveLength(4);
    expect(panel).toContain(
      "<strong>Mastodon:</strong> post statuses and upload their photos (the write:statuses and write:media scopes). When you connect, it reads your account name to show which account is connected.",
    );
    expect(panel).toContain(
      "<strong>Bluesky:</strong> create posts and upload the photos in them, nothing else.",
    );
    expect(panel).toContain("<strong>GitHub:</strong> it writes only to the repository you choose");
    expect(panel).toContain(
      "Choosing Only select repositories when you install the App keeps it from reaching your other repositories at all.",
    );
    expect(panel).toContain("<strong>AI, optional:</strong> title and tag suggestions");
    expect(page).toContain(
      `Tokens are stored encrypted. <a href="${securityUrl}">Read SECURITY.md</a>`,
    );
  });

  it("puts a space before the link in the self-hosting answer", () => {
    const sourceUrl = "https://example.com/homepost";
    const page = render("landing", { sourceUrl });
    expect(page).toContain(`Yes. The <a href="${sourceUrl}#readme">README</a> explains how.`);
  });

  it("uses the same Mastodon and Bluesky marks as the hero", () => {
    const art = between(html, 'class="hero-art"', "</section>");
    const panel = between(html, '<ul class="access-panel">', "</ul>");
    const marks = [...art.matchAll(/<path fill="currentColor" d="([^"]+)"/g)].map((m) => m[1]);
    expect(marks).toHaveLength(2);
    for (const mark of marks) expect(panel).toContain(mark);
  });

  it("shows what you need in a callout with host badges", () => {
    const callout = between(html, '<div class="callout">', "</section>");
    expect(callout).toContain(
      `A Hugo, Jekyll, Eleventy, Hexo, Zola or Astro site, or one of the ${OTHER_SITES_LINK} that work, in a GitHub repository that already rebuilds on push`,
    );
    expect(callout).toContain(
      '<ul class="badges" aria-hidden="true"><li>Netlify</li><li>Cloudflare Pages</li><li>GitHub Pages</li></ul>',
    );
  });

  it("renders each FAQ question as a details disclosure", () => {
    const faq = between(html, '<div class="landing-faq">', "</section>");
    expect(faq.match(/<details><summary><span>/g)).toHaveLength(4);
    expect(faq).toContain("<span>Does it work with my theme?</span>");
    expect(faq).toContain("<p>Nothing.</p>");
    expect(faq).toContain(
      "Notes use the standard front matter of Hugo, Jekyll, Eleventy, Hexo, Zola or Astro,",
    );
  });

  it("keeps the Hugo sample file and names every preset in the meta descriptions", () => {
    const page = render("landing", { sample: sampleNoteFile() });
    const description =
      "Post from your phone to your own blog, then to Mastodon and Bluesky. Works with Hugo, Jekyll, Eleventy (Build Awesome), Hexo, Zola, Astro and other Markdown sites.";
    expect(page).toContain(`<meta name="description" content="${description}">`);
    expect(page).toContain(`<meta property="og:description" content="${description}">`);
    expect(page).toContain(`<meta name="twitter:description" content="${description}">`);
    expect(page).toContain("<code>content/2026/05/12/squeaky-gate-fixed.md</code>");
    expect(page).toContain("+++");
  });

  it("sets og:image with an absolute URL and a large card only when publicUrl is set", () => {
    const withUrl = render("landing", { publicUrl: "https://homepost.site" });
    expect(withUrl).toContain(
      '<meta property="og:image" content="https://homepost.site/images/social-preview.png">',
    );
    expect(withUrl).toContain('<meta property="og:image:width" content="1280">');
    expect(withUrl).toContain('<meta property="og:image:height" content="640">');
    expect(withUrl).toMatch(/<meta property="og:image:alt" content="Homepost: [^"]+">/);
    expect(withUrl).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(withUrl).not.toContain('content="summary">');

    const without = render("landing", {});
    expect(without).not.toContain("og:image");
    expect(without).toContain('<meta name="twitter:card" content="summary">');
    expect(without).not.toContain("summary_large_image");
  });

  it("serves the social preview PNG", async () => {
    const app = express();
    app.use(express.static(path.join(views, "..", "public")));
    const res = await request(app).get("/images/social-preview.png");
    expect(res.status).toBe(200);
    expect(res.type).toBe("image/png");
    expect(res.body.length).toBeLessThan(1024 * 1024);
  });

  // GitHub and browsers render an SVG only if it is well-formed XML, and an XML comment may not
  // contain "--" (a command line pasted into one broke social-preview.svg once).
  it("keeps the images in docs/images well-formed enough to render", () => {
    const dir = path.join(views, "..", "docs", "images");
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".svg"))) {
      const svg = fs.readFileSync(path.join(dir, name), "utf8");
      expect(svg, name).toMatch(/<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      for (const [, comment] of svg.matchAll(/<!--([\s\S]*?)-->/g)) {
        expect(comment, name).not.toContain("--");
      }
    }
  });

  it("hides every icon from screen readers", () => {
    const below = html.slice(html.indexOf('<section class="landing-section"'));
    const icons = below.match(/<svg[^>]*>/g);
    expect(icons.length).toBeGreaterThan(10);
    for (const icon of icons) expect(icon).toContain('aria-hidden="true"');
  });

  it("shows the signed-out top bar on the landing page only", () => {
    expect(render("privacy", {})).not.toContain("topbar");
    expect(render("login", { bodyClass: "login-page" })).not.toContain("topbar");
  });
});

describe("privacy", () => {
  const sourceUrl = "https://github.com/christosgkoros/homepost";
  const securityUrl = `${sourceUrl}/blob/main/SECURITY.md`;
  const html = render("privacy", { sourceUrl, securityUrl });

  it("has a last-updated date and its sections in order", () => {
    const order = [
      "<h1>Privacy</h1>",
      "Last updated: ",
      "<h2>What is stored</h2>",
      "<h2>What is not stored</h2>",
      "<h2>How secrets are protected</h2>",
      "<h2>Cookies</h2>",
      "<h2>Who else sees data</h2>",
      "<h2>Logs</h2>",
      "<h2>Deleting your data</h2>",
      "<h2>Contact</h2>",
      "<h2>Changes</h2>",
      '<footer class="site-footer">',
    ].map((marker) => html.indexOf(marker));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/Last updated: \d{1,2} \w+ \d{4}/);
  });

  it("links SECURITY.md, the account page, issues and its own history, with no scripts", () => {
    expect(html).toContain(`<a href="${securityUrl}">SECURITY.md</a>`);
    expect(html).toContain('<a href="/account">account page</a>');
    expect(html).toContain(`<a href="${sourceUrl}/issues">issue on GitHub</a>`);
    expect(html).toContain(`<a href="${sourceUrl}/commits/main/views/privacy.pug">`);
    expect(html).toContain("<code>connect.sid</code>");
    expect(html).not.toContain("<script");
  });

  it("describes token caching, both logs, retention and what deletion can't reach", () => {
    expect(html).not.toContain("for that commit only");
    expect(html).toContain("until 5 minutes before it expires");
    expect(html).toContain("gone when the server restarts");
    expect(html).toContain("without the query string");
    expect(html).toContain("Google Cloud's request log");
    expect(html).toContain("kept for 30 days");
    expect(html).toContain("restore history");
    expect(html).not.toContain("One exception to know about");
  });

  it("says drafts in a public repository can be read and stay in its history", () => {
    expect(html).toContain(
      "Drafts are committed to your repository too: when the repository is public, anyone can read them on GitHub, and they stay in its history",
    );
  });

  it("gives the contact email as a mailto: link when one is set", () => {
    const withEmail = render("privacy", { sourceUrl, securityUrl, contactEmail: "hi@example.com" });
    expect(withEmail).toContain('Email <a href="mailto:hi@example.com">hi@example.com</a>');
    expect(withEmail).not.toContain(`${sourceUrl}/issues`);
    expect(html).not.toContain("mailto:");
  });
});

describe("terms", () => {
  const sourceUrl = "https://github.com/christosgkoros/homepost";
  const securityUrl = `${sourceUrl}/blob/main/SECURITY.md`;
  const html = render("terms", { sourceUrl, securityUrl });

  it("has a last-updated date and its sections in order", () => {
    const order = [
      "<h1>Terms of use</h1>",
      "Last updated: ",
      "<h2>What Homepost is</h2>",
      "<h2>What you may not use it for</h2>",
      "<h2>What you publish is yours</h2>",
      "<h2>Suspending and deleting accounts</h2>",
      "<h2>Reporting abuse</h2>",
      "<h2>Open source</h2>",
      "<h2>Changes</h2>",
      '<footer class="site-footer">',
    ].map((marker) => html.indexOf(marker));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/Last updated: \d{1,2} \w+ \d{4}/);
  });

  it("names the service's limits and what may not be posted", () => {
    expect(html).toContain("free service");
    expect(html).toContain("no warranty");
    expect(html).toContain("may change or stop");
    for (const word of ["spam", "harassment", "illegal", "pretend to be someone else", "malware"]) {
      expect(html).toContain(word);
    }
    expect(html).toContain("that are yours");
    expect(html).toContain("You are responsible for everything you publish");
    expect(html).toContain("may suspend or delete an account");
  });

  it("links the account page, the repository, AGPL-3.0, SECURITY.md and its own history", () => {
    expect(html).toContain('<a href="/account">account page</a>');
    expect(html).toContain(`<a href="${sourceUrl}">its repository on GitHub</a>`);
    expect(html).toContain("AGPL-3.0");
    expect(html).toContain(`<a href="${securityUrl}">SECURITY.md</a>`);
    expect(html).toContain(`<a href="${sourceUrl}/commits/main/views/terms.pug">`);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("topbar");
  });

  it("sends abuse reports to the contact email, or to GitHub issues without one", () => {
    expect(html).toContain(`<a href="${sourceUrl}/issues">issue on GitHub</a>`);
    expect(html).not.toContain("mailto:");
    const withEmail = render("terms", {
      sourceUrl,
      securityUrl,
      contactEmail: "abuse@example.com",
    });
    expect(withEmail).toContain('<a href="mailto:abuse@example.com">abuse@example.com</a>');
    expect(withEmail).not.toContain(`${sourceUrl}/issues`);
  });
});

describe("layout", () => {
  it("shows the account bar only when signed in", () => {
    const signedOut = render("login", {});
    expect(signedOut).not.toContain("topbar");

    const signedIn = render("index", { user, note: "", title: "", tags: "" });
    // topbar-signed-in scopes the phone-width rules to this bar (the signed-out one is unchanged)
    expect(signedIn).toContain('<header class="topbar topbar-signed-in">');
    expect(signedIn).toContain('<span class="account-email">octocat</span>');
    expect(signedIn).toContain('src="https://example.com/me.png"');
  });

  it("builds the page title from pageTitle", () => {
    expect(render("login", { pageTitle: "Sign in" })).toContain(
      "<title>Sign in · Homepost</title>",
    );
    expect(render("error", { message: "x", error: {}, status: 500 })).toContain(
      "<title>Homepost</title>",
    );
  });
});

describe("login", () => {
  it("renders the GitHub sign-in button, the one-repository note and an error", () => {
    const html = render("login", {
      pageTitle: "Sign in",
      bodyClass: "login-page",
      error: "That GitHub account isn't allowed",
    });
    expect(html).toContain('<body class="login-page">');
    expect(html).toContain('href="/auth/github"');
    expect(html).toContain("<span>Continue with GitHub</span>");
    expect(html).toContain("access to one repository");
    expect(html).not.toMatch(/google/i);
    expect(html).toContain("<svg");
    expect(html).toContain(
      '<div class="alert" role="alert">That GitHub account isn\'t allowed</div>',
    );
  });
});

describe("composer", () => {
  it("renders an empty composer with AI available", () => {
    const empty = { title: "", note: "", tags: "" };
    const html = render("index", { user, aiEnabled: true, ...empty });
    expect(html).toContain("Title and tags are optional. AI can suggest");
    expect(html).toContain('data-ai="on"');
    expect(html).toContain("0 characters");
    expect(html).toContain("autofocus");
    // Two actions: Publish (first, so Enter publishes) and Suggest, enabled while a field is empty
    expect(html).toMatch(/value="publish" data-publish>.*value="suggest" data-suggest>/s);
    expect(html).toContain("Suggest title &amp; tags");
    expect(html).toContain(">Publish</span>");
    // The AI badges are there for composer.js to show, but hidden until it suggests
    expect(html.match(/class="badge" data-ai-badge="(title|tags)" hidden>/g)).toHaveLength(2);
    expect(html).not.toMatch(/class="badge"[^>]*data-ai-badge="[a-z]+">/);
    expect(html).toContain('<div class="alert" role="alert" data-error hidden></div>');
    expect(html).not.toMatch(/name="title"[^>]*required/);
    expect(html).not.toMatch(/name="tags"[^>]*required/);
    expect(html).toContain('src="/javascripts/composer.js"');
  });

  it("labels the main field Body, still submitted as note", () => {
    const html = render("index", { user, title: "", note: "", tags: "" });
    expect(html).toContain('<label for="note">Body</label>');
    expect(html).toContain('<textarea id="note" name="note"');
    expect(html).not.toContain(">Note</label>");
  });

  it("renders the four plain photo inputs for browsers without JavaScript, and Add photo", () => {
    const html = render("index", { user, title: "", note: "", tags: "", photoAlts: ["", "A cat"] });
    for (const n of [1, 2, 3, 4]) {
      expect(html).toMatch(new RegExp(`<input type="file" name="photo_${n}"[^>]*data-photo-file>`));
      expect(html).toMatch(new RegExp(`<input type="text" name="alt_${n}"`));
      expect(html).toContain(`aria-label="Remove photo ${n}"`);
    }
    expect(html).toMatch(/name="alt_2" value="A cat"/);
    // The plain inputs aren't hidden in the markup: composer.js hides them with is-enhanced
    expect(html).toContain('<fieldset class="field photos" data-photos data-max-photo-mb="10"');
    expect(html).not.toContain("is-enhanced");
    expect(html).not.toMatch(/data-photo-file[^>]*hidden/);
    // The picker has no name, so it is never submitted; its files move into the slots
    expect(html).toMatch(/<input type="file" multiple[^>]*data-photo-picker>/);
    expect(html).not.toMatch(/name="[^"]*"[^>]*data-photo-picker/);
    expect(html).toMatch(/<button class="button button-small" type="button" data-photo-add>/);
    expect(html).toContain("Add photo</span>");
  });

  it("offers only Publish, with an optional title and tags, when no AI is available", () => {
    const html = render("index", { user, title: "", note: "", tags: "" });
    expect(html).toContain("Title and tags are optional.");
    expect(html).toContain('data-ai="off"');
    expect(html).not.toContain("badge");
    expect(html).not.toMatch(/name="title"[^>]*required/);
    expect(html).not.toMatch(/name="tags"[^>]*required/);
    expect(html).not.toContain("data-suggest");
    expect(html).not.toContain("Suggest title &amp; tags");
    expect(html).toContain(">Publish</span>");
  });

  it("disables Suggest once the title and tags are both filled in", () => {
    const filled = render("index", { user, aiEnabled: true, note: "n", title: "T", tags: "a" });
    expect(filled).toMatch(/data-suggest disabled/);
    expect(filled).not.toMatch(/data-publish[^>]*disabled/);
    const half = render("index", { user, aiEnabled: true, note: "n", title: "T", tags: "" });
    expect(half).not.toMatch(/data-suggest disabled/);
  });

  it("renders the suggestion state with escaped values", () => {
    const html = render("index", {
      user,
      suggested: true,
      note: "Hello <b>world</b>",
      title: 'A "quoted" title',
      tags: "apis ai",
    });
    expect(html).toContain("Review the suggestions");
    expect(html.match(/class="badge"/g)).toHaveLength(2);
    expect(html).toContain("Hello &lt;b&gt;world&lt;/b&gt;</textarea>");
    expect(html).toContain('value="A &quot;quoted&quot; title"');
    expect(html).toContain('value="apis ai"');
    expect(html).not.toContain('name="source"');
    expect(html).toContain("18 characters");
    expect(html).not.toContain("autofocus");
    expect(html).toContain(">Publish</span>");
  });

  describe("network counters", () => {
    const { noteCounters, MASTODON_LIMIT, BLUESKY_LIMIT } = require("../util/postLimits");
    const compose = (note, networks) =>
      render("index", {
        user,
        title: "",
        tags: "",
        note,
        noteCounters: (text) => noteCounters(text, networks),
      });

    it("shows only the plain count with no network connected", () => {
      const html = compose("Hello", []);
      expect(html).toContain("5 characters");
      expect(html).not.toContain("data-counter");
      expect(html).not.toContain("Mastodon");
      expect(html).not.toContain("Bluesky");
    });

    it("shows only the plain count when the page has no counters (reconnect)", () => {
      const html = render("index", { user, title: "", tags: "", note: "Hello" });
      expect(html).toContain("5 characters");
      expect(html).not.toContain("data-counter");
    });

    it("shows a Mastodon counter with the server's limit", () => {
      const html = compose("Hello", ["Mastodon"]);
      expect(html).toContain("5 characters");
      expect(html).toContain(`Mastodon 5 / ${MASTODON_LIMIT}`);
      expect(html).toContain(`data-limit="${MASTODON_LIMIT}"`);
      expect(html).toContain('data-unit="characters"');
      expect(html).not.toContain("Bluesky");
      expect(html).not.toContain("will be shortened");
    });

    it("shows both counters, counting emoji as one grapheme on Bluesky", () => {
      const html = compose("👍🏽 ok", ["Mastodon", "Bluesky"]);
      expect(html).toContain(`Mastodon 7 / ${MASTODON_LIMIT}`);
      expect(html).toContain(`Bluesky 4 / ${BLUESKY_LIMIT}`);
      expect(html).toContain(`data-limit="${BLUESKY_LIMIT}"`);
      expect(html).toContain('data-unit="graphemes"');
      expect(html).not.toContain("is-over");
    });

    it("warns on each network the note is over, without blocking publishing", () => {
      const html = compose("a".repeat(BLUESKY_LIMIT + 1), ["Mastodon", "Bluesky"]);
      expect(html).toContain(`Mastodon ${BLUESKY_LIMIT + 1} / ${MASTODON_LIMIT}</span>`);
      expect(html).toContain(
        `Bluesky ${BLUESKY_LIMIT + 1} / ${BLUESKY_LIMIT} · will be shortened</span>`,
      );
      expect(html.match(/is-over/g)).toHaveLength(1);
      expect(html).not.toMatch(/data-submit[^>]*disabled/);
    });
  });

  it("shows an error", () => {
    const html = render("index", {
      user,
      note: "n",
      title: "",
      tags: "",
      error: "Could not publish",
    });
    expect(html).toContain('<div class="alert" role="alert" data-error>Could not publish</div>');
  });
});

describe("success", () => {
  it("renders a published note with a post link", () => {
    const html = render("success", {
      user,
      pageTitle: "Published",
      published: { title: "Hello world" },
      draft: false,
      postUrl: "https://blog.example.com/notes/2026/01/05/hello-world/",
      posts: [
        { network: "Mastodon", ok: true, url: "https://mastodon.example/@me/1" },
        { network: "Other", ok: true },
        { network: "Broken", ok: false, error: "<HTTP 500>" },
      ],
    });
    expect(html).toContain("<h1>Published</h1>");
    expect(html).toContain("Hello world");
    expect(html).toContain(
      'Posted to Mastodon <a href="https://mastodon.example/@me/1" target="_blank" rel="noopener">View</a>',
    );
    expect(html).toContain("<li>Posted to Other</li>");
    expect(html).toContain(`<li class="failed">Couldn't post to Broken: &lt;HTTP 500&gt;</li>`);
    expect(html).toContain('href="https://blog.example.com/notes/2026/01/05/hello-world/"');
    expect(html).toContain("finishes building");
  });

  it("renders a draft without a post link", () => {
    const html = render("success", {
      published: { title: "Hello world" },
      draft: true,
      postUrl: "https://blog.example.com/notes/x/",
    });
    expect(html).toContain("Saved as a draft");
    expect(html).not.toContain("View post");
    expect(html).not.toContain("Posted to");
  });

  it("renders an untitled note without an empty title line", () => {
    const html = render("success", {
      published: { title: "", note: "Just a thought" },
      postUrl: "https://blog.example.com/notes/just-a-thought-093000/",
      posts: [{ network: "Mastodon", ok: true }],
    });
    expect(html).toContain("<h1>Published</h1>");
    expect(html).not.toContain("done-title");
    expect(html).toContain("<li>Posted to Mastodon</li>");
    expect(html).toContain('href="https://blog.example.com/notes/just-a-thought-093000/"');
  });
});

describe("error", () => {
  it("renders a 404", () => {
    const html = render("error", { status: 404, message: "Not Found", error: {} });
    expect(html).toContain("Page not found");
    expect(html).toContain("Not Found");
    expect(html).not.toContain("stack");
  });

  it("renders a 429", () => {
    const html = render("error", { status: 429, message: "Too many requests", error: {} });
    expect(html).toContain("Slow down");
    expect(html).toContain("Too many requests");
  });

  it("renders a 500 with the stack in development", () => {
    const html = render("error", {
      status: 500,
      message: "Boom",
      error: { stack: "Error: Boom\n  at x" },
    });
    expect(html).toContain("Something went wrong");
    expect(html).toContain('<pre class="stack" tabindex="0">Error: Boom');
  });
});

describe("Express view engine", () => {
  it("renders the .pug templates through res.render", async () => {
    const app = express();
    app.set("views", views);
    app.set("view engine", "pug");
    app.get("/", (req, res) =>
      res.render("error", { status: 404, message: "Not Found", error: {} }),
    );

    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/html");
    expect(res.text).toContain("Page not found");
  });
});
