import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { SHARE_MAX, sharedNote } = require("./share");

describe("the manifest's share target", () => {
  it("posts title, text, url and the composer's photo types to /share", () => {
    const file = path.join(import.meta.dirname, "..", "public", "site.webmanifest");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    expect(manifest.share_target).toEqual({
      action: "/share",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [{ name: "files", accept: ["image/jpeg", "image/png", "image/webp", "image/gif"] }],
      },
    });
  });
});

describe("sharedNote", () => {
  it("uses the text", () => {
    expect(sharedNote({ text: "Worth a read", title: "Ignored" })).toBe("Worth a read");
  });

  it("uses the url", () => {
    expect(sharedNote({ url: "https://example.com/a", title: "Ignored" })).toBe(
      "https://example.com/a",
    );
  });

  it("puts the url on its own line after the text", () => {
    expect(sharedNote({ text: "Worth a read ", url: " https://example.com/a" })).toBe(
      "Worth a read\nhttps://example.com/a",
    );
  });

  it("doesn't add the url twice", () => {
    const text = "Worth a read https://example.com/a";
    expect(sharedNote({ text, url: "https://example.com/a" })).toBe(text);
  });

  it("falls back to the title when text and url are empty", () => {
    expect(sharedNote({ title: "A page", text: " ", url: "" })).toBe("A page");
  });

  it("is empty when nothing was shared", () => {
    expect(sharedNote({})).toBe("");
    expect(sharedNote(undefined)).toBe("");
  });

  it("ignores arrays and objects", () => {
    expect(sharedNote({ text: ["a", "b"], url: { x: "y" }, title: "T" })).toBe("T");
    expect(sharedNote({ text: ["a"], url: ["b"], title: { a: 1 } })).toBe("");
  });

  it("caps every parameter and the note", () => {
    const long = "x".repeat(SHARE_MAX + 50);
    expect(sharedNote({ text: long })).toHaveLength(SHARE_MAX);
    expect(sharedNote({ title: long })).toHaveLength(SHARE_MAX);
    expect(sharedNote({ text: long, url: "https://example.com" })).toHaveLength(SHARE_MAX);
  });
});
