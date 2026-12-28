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
    const gif = path.join(PUBLIC, "..", "docs", "images", "demo.gif");
    expect(fs.statSync(gif).size).toBeLessThan(3 * 1024 * 1024);
  });
});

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
