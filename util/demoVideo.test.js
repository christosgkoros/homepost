import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { demoVideo, videoStatic } = require("./demoVideo");
const { CSP } = require("./securityHeaders");

const PUBLIC = path.join(import.meta.dirname, "..", "public");

describe("demoVideo", () => {
  it("links the committed files with a hash of each", () => {
    const urls = demoVideo();
    expect(urls.mp4).toMatch(/^\/videos\/demo\.mp4\?v=[0-9a-f]{12}$/);
    expect(urls.webm).toMatch(/^\/videos\/demo\.webm\?v=[0-9a-f]{12}$/);
    expect(urls.poster).toMatch(/^\/videos\/demo-poster\.jpg\?v=[0-9a-f]{12}$/);
  });

  it("changes the hash when a file changes, and leaves a missing file's path as it is", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-video-"));
    fs.mkdirSync(path.join(dir, "videos"));
    fs.writeFileSync(path.join(dir, "videos", "demo.mp4"), "one");
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "demo-video-"));
    fs.mkdirSync(path.join(other, "videos"));
    fs.writeFileSync(path.join(other, "videos", "demo.mp4"), "two");
    expect(demoVideo(dir).mp4).not.toBe(demoVideo(other).mp4);
    expect(demoVideo(dir).webm).toBe("/videos/demo.webm");
  });

  it("keeps the committed files within their size budgets", () => {
    const size = (file) => fs.statSync(path.join(PUBLIC, file)).size;
    expect(size("videos/demo.mp4")).toBeLessThan(3 * 1024 * 1024);
    expect(size("videos/demo.webm")).toBeLessThan(3 * 1024 * 1024);
    expect(size("videos/demo-poster.jpg")).toBeGreaterThan(0);
    expect(size("videos/demo-poster.jpg")).toBeLessThan(250 * 1024);
  });

  it("has a 2× poster the video's size, 1080×1350", () => {
    const poster = fs.readFileSync(path.join(PUBLIC, "videos", "demo-poster.jpg"));
    expect(jpegSize(poster)).toEqual({ width: 1080, height: 1350 });
  });
});

describe("the README's storyboard", () => {
  const ROOT = path.join(PUBLIC, "..");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const storyboard = path.join(ROOT, "docs", "images", "demo-storyboard.jpg");

  it("is 1440 px wide and under 600 KB, and the old GIF is gone", () => {
    const file = fs.readFileSync(storyboard);
    expect(file.length).toBeLessThan(600 * 1024);
    expect(jpegSize(file).width).toBe(1440);
    expect(fs.existsSync(path.join(ROOT, "docs", "images", "demo.gif"))).toBe(false);
    expect(readme).not.toContain("demo.gif");
  });

  it("sits under the hero and tagline, before How it works, linking to the landing page's demo", () => {
    const img = readme.match(
      /<a href="([^"]+)"><img src="docs\/images\/demo-storyboard\.jpg"[^>]*>/,
    );
    expect(img).not.toBeNull();
    expect(img[1]).toBe("https://homepost.site/#demo");
    expect(img[0]).toContain('width="720"');
    expect(img[0]).toMatch(/alt="Four frames[^"]+Write a note[^"]+Shared with a link back/);
    expect(img.index).toBeGreaterThan(readme.indexOf("hero-light.svg"));
    expect(img.index).toBeGreaterThan(readme.indexOf("<strong>Post from your phone"));
    expect(img.index).toBeLessThan(readme.indexOf("## How it works"));
  });
});

/** A JPEG's size, from its start-of-frame segment */
function jpegSize(buf) {
  for (let i = 2; i + 9 < buf.length; i += 2 + buf.readUInt16BE(i + 2)) {
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xc2) {
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    }
  }
  throw new Error("No start-of-frame segment");
}

describe("videoStatic", () => {
  const app = express();
  app.use("/videos", videoStatic());

  it.each([
    ["demo.mp4", "video/mp4"],
    ["demo.webm", "video/webm"],
    ["demo-poster.jpg", "image/jpeg"],
  ])("serves %s as %s, cached for a year", async (file, type) => {
    const res = await request(app).get(`/videos/${file}?v=abc`);
    expect(res.status).toBe(200);
    expect(res.type).toBe(type);
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("answers range requests, which Safari needs to play a video", async () => {
    const res = await request(app).get("/videos/demo.mp4").set("Range", "bytes=0-99");
    expect(res.status).toBe(206);
    expect(res.headers["content-length"]).toBe("100");
  });

  it("is allowed by the Content Security Policy, which has no media-src of its own", () => {
    expect(CSP).toContain("default-src 'self'");
    expect(CSP).not.toContain("media-src");
  });
});
