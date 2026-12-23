import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const pug = require("pug");
const express = require("express");
const request = require("supertest");

const views = import.meta.dirname;
const render = (name, locals = {}) => pug.renderFile(path.join(views, `${name}.pug`), locals);

const { commitInfo } = require("../util/version");

const user = { login: "octocat", avatarUrl: "https://example.com/me.png" };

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
      `<footer class="site-footer">${securityLink} · ${privacyLink} · <a href="https://github.com/christosgkoros/homepost/commit/${sha}"`,
    );
  });

  const privacyLink = '<a href="/privacy">Privacy</a>';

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
      '<p class="lede">Post from your phone to your own Hugo site, then to Mastodon and Bluesky.</p>',
    );
    expect(html).not.toContain("AI");
    expect(html).toContain('href="/auth/github"');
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
      "<h1>Post from your phone to your own Hugo site, then to Mastodon and Bluesky.</h1>",
      "<h2>How it works</h2>",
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

  it("hides the hero picture from screen readers and draws it without images", () => {
    expect(html).toContain('<div class="hero-art" aria-hidden="true">');
    const art = html.slice(html.indexOf('class="hero-art"'), html.indexOf("</section>"));
    expect(art).toContain("yourname.example");
    expect(art).toContain("Mastodon");
    expect(art).toContain("Bluesky");
    expect(art).not.toContain("<img");
    expect(art).not.toContain("@");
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
});

describe("layout", () => {
  it("shows the account bar only when signed in", () => {
    const signedOut = render("login", {});
    expect(signedOut).not.toContain("topbar");

    const signedIn = render("index", { user, note: "", title: "", tags: "" });
    expect(signedIn).toContain('<header class="topbar">');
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
    expect(html).not.toContain("badge");
    expect(html).not.toMatch(/name="title"[^>]*required/);
    expect(html).not.toMatch(/name="tags"[^>]*required/);
    expect(html).toContain('src="/javascripts/composer.js"');
  });

  it("offers only Publish, with an optional title and tags, when no AI is available", () => {
    const html = render("index", { user, title: "", note: "", tags: "" });
    expect(html).toContain("Title and tags are optional.");
    expect(html).toContain('data-ai="off"');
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
    expect(html).toContain('<div class="alert" role="alert">Could not publish</div>');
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
    expect(html).toContain('<pre class="stack">Error: Boom');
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
