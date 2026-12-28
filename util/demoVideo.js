// The landing page's demo video in public/videos (npm run demo:record writes it). Its URLs carry
// a hash of each file, so /videos/ can be cached for a year and a new recording still reaches
// visitors at once.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

const PUBLIC_DIR = path.join(__dirname, "..", "public");
const FILES = {
  mp4: "/videos/demo.mp4",
  webm: "/videos/demo.webm",
  poster: "/videos/demo-poster.jpg",
};

/**
 * @param {string} urlPath under public/
 * @param {string} dir
 * @returns {string} the path with ?v= and the file's hash, or as given when the file is missing
 */
function versioned(urlPath, dir) {
  try {
    const bytes = fs.readFileSync(path.join(dir, urlPath));
    return `${urlPath}?v=${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12)}`;
  } catch {
    return urlPath;
  }
}

/** @type {Map<string, { mp4: string, webm: string, poster: string }>} */
const cache = new Map();

/**
 * The video's URLs for the landing page, hashed once per process.
 * @param {string} [dir] the public folder
 * @returns {{ mp4: string, webm: string, poster: string }}
 */
function demoVideo(dir = PUBLIC_DIR) {
  if (!cache.has(dir)) {
    cache.set(dir, {
      mp4: versioned(FILES.mp4, dir),
      webm: versioned(FILES.webm, dir),
      poster: versioned(FILES.poster, dir),
    });
  }
  return cache.get(dir);
}

/**
 * Serves public/videos with a year-long cache: the landing page links them with their hash.
 * express.static sets the content types and answers range requests, which Safari needs to play.
 * @param {string} [dir] the public folder
 */
function videoStatic(dir = PUBLIC_DIR) {
  return express.static(path.join(dir, "videos"), { maxAge: "365d", immutable: true });
}

module.exports = { demoVideo, videoStatic };
