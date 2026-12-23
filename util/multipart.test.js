import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { multipartForm, parseMultipart, MAX_FIELDS } = require("./multipart");
const { MAX_IMAGES, MAX_IMAGE_BYTES } = require("./images");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

// parts: [[name, value]] with a string value for a text field, or { file, name } for a file
function multipart(parts) {
  const boundary = "----homepost-test";
  const chunks = parts.flatMap(([name, value]) => {
    const head =
      typeof value === "string"
        ? `Content-Disposition: form-data; name="${name}"\r\n\r\n`
        : `Content-Disposition: form-data; name="${name}"; filename="${value.name ?? "p.png"}"\r\n` +
          "Content-Type: application/octet-stream\r\n\r\n";
    return [
      Buffer.from(`--${boundary}\r\n${head}`),
      typeof value === "string" ? Buffer.from(value) : value.file,
      Buffer.from("\r\n"),
    ];
  });
  return {
    buffer: Buffer.concat([...chunks, Buffer.from(`--${boundary}--\r\n`)]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

const parse = (parts) => {
  const { buffer, contentType } = multipart(parts);
  return parseMultipart(buffer, contentType);
};

describe("parseMultipart", () => {
  it("returns the text fields like urlencoded and the non-empty files in memory", async () => {
    const { body, files } = await parse([
      ["note", "Hi\r\nthere"],
      ["share", "Mastodon"],
      ["share", "Bluesky"],
      ["photo_1", { file: PNG }],
      ["photo_2", { file: Buffer.alloc(0), name: "" }],
      ["alt_1", "A cat"],
    ]);
    expect({ ...body }).toEqual({
      note: "Hi\r\nthere",
      share: ["Mastodon", "Bluesky"],
      alt_1: "A cat",
    });
    expect(files).toHaveLength(1);
    expect(files[0].field).toBe("photo_1");
    expect(files[0].buffer.equals(PNG)).toBe(true);
  });

  it("keeps __proto__ as a plain field", async () => {
    const { body } = await parse([["__proto__", "x"]]);
    expect(body.__proto__).toBe("x");
    expect({}.x).toBeUndefined();
  });

  it(`refuses more than ${MAX_IMAGES} photos`, async () => {
    const parts = Array.from({ length: MAX_IMAGES + 1 }, (_, i) => [`photo_${i}`, { file: PNG }]);
    await expect(parse(parts)).rejects.toMatchObject({
      status: 413,
      message: "Attach at most 4 photos.",
    });
  });

  it("refuses a photo over the size limit", async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES - PNG.length + 1)]);
    await expect(parse([["photo_1", { file: big }]])).rejects.toMatchObject({ status: 413 });
    const exact = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES - PNG.length)]);
    expect((await parse([["photo_1", { file: exact }]])).files).toHaveLength(1);
  });

  it("caps the number of fields", async () => {
    const parts = Array.from({ length: MAX_FIELDS + MAX_IMAGES + 1 }, (_, i) => [`f${i}`, "x"]);
    await expect(parse(parts)).rejects.toMatchObject({ status: 413 });
  });

  it("refuses a malformed body with 400", async () => {
    await expect(
      parseMultipart(Buffer.from("not multipart"), "multipart/form-data; boundary=x"),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("multipartForm", () => {
  function app(signedIn) {
    const a = express();
    a.use((req, res, next) => {
      req.isAuthenticated = () => signedIn;
      next();
    });
    a.post("/", multipartForm, (req, res) =>
      res.json({ body: req.body ?? null, files: (req.files || []).length }),
    );
    // eslint-disable-next-line no-unused-vars -- Express spots error handlers by their four parameters
    a.use((err, req, res, next) => res.status(err.status || 500).send(err.message));
    return a;
  }

  it("parses a signed-in user's form", async () => {
    const res = await request(app(true))
      .post("/")
      .field("note", "Hi")
      .attach("photo_1", PNG, "p.png");
    expect(res.body).toEqual({ body: { note: "Hi" }, files: 1 });
  });

  it("doesn't read a signed-out request", async () => {
    const res = await request(app(false))
      .post("/")
      .field("note", "Hi")
      .attach("photo_1", PNG, "p.png");
    expect(res.body).toEqual({ body: null, files: 0 });
  });

  it("refuses a body past the overall cap with 413 before parsing it", async () => {
    const huge = Buffer.alloc((MAX_IMAGES + 1) * MAX_IMAGE_BYTES);
    const res = await request(app(true)).post("/").attach("photo_1", huge, "p.png");
    expect(res.status).toBe(413);
    expect(res.text).toContain("10 MB or smaller");
  });
});
