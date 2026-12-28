import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pug from "pug";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("./demo-record.mjs", import.meta.url));

// The recording itself needs Chromium and ffmpeg, so CI never runs it; only this check
describe("demo-record", () => {
  it("stops before recording, saying how to install ffmpeg, when it isn't on the PATH", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "no-ffmpeg-"));
    const run = spawnSync(process.execPath, [script], {
      env: { ...process.env, PATH: empty },
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("ffmpeg isn't on your PATH");
    expect(run.stderr).toContain("brew install ffmpeg");
    expect(run.stderr).toContain("apt install ffmpeg");
    expect(run.stdout).not.toContain("Recorded");
  });
});

describe("demo-stage", () => {
  const views = fileURLToPath(new URL("../views/", import.meta.url));
  const stage = pug.renderFile(fileURLToPath(new URL("./demo-stage.pug", import.meta.url)), {
    captions: ["Write a note", "Publish", "File", "Site", "Shared"],
  });
  const hero = pug.render("include mixins/landing-hero-art\n+landingHeroArt", {
    filename: path.join(views, "stage-test.pug"),
  });
  // The markup, after the stage's own styles (which name the layers too)
  const body = stage.slice(stage.indexOf("<body"));
  const layer = (name, next) =>
    body.slice(body.indexOf(`data-layer="${name}"`), next && body.indexOf(`data-layer="${next}"`));

  it("renders the landing page's own hero for the file and the cards, so they can't drift", () => {
    expect(layer("file", "site")).toContain(hero);
    expect(layer("posts")).toContain(hero);
    expect(hero).toContain("yourname/blog");
    expect(hero).toContain("Mastodon");
    expect(hero).toContain("Bluesky");
  });

  it("puts each caption in the band above the layers, and the app's stylesheet first", () => {
    expect(stage).toContain('<link rel="stylesheet" href="/stylesheets/style.css">');
    expect(stage.match(/<p class="stage-caption" data-caption="\d"/g)).toHaveLength(5);
    expect(body.indexOf("data-caption=")).toBeLessThan(body.indexOf("data-layer="));
    expect(stage).toMatch(/\.stage-caption \{[^}]*height: 96px/);
    expect(stage).toMatch(/\.stage-layer \{[^}]*inset: 96px 0 24px/);
  });

  it("shows the post on the site at its link, with nobody's real names", () => {
    const site = layer("site", "posts");
    expect(site).toContain('<span class="hero-repo">yourname.example</span>/notes/');
    expect(site).toContain("<h1>Squeaky gate fixed</h1>");
    expect(site).toContain('<span class="hero-chip">home</span>');
  });
});
