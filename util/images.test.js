import { createRequire } from "node:module";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const img = require("./images");

const date = new Date(2026, 0, 5, 9, 3);
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

// A JPEG segment: marker, 2-byte length (counting itself), payload
function seg(marker, payload) {
  const body = Buffer.from(payload);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, body]);
}

// The fixture photo: a complete baseline 8x8 greyscale JPEG (one flat block), with optional
// segments between SOI and the frame header and optional bytes after EOI
const JFIF = seg(0xe0, [...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const ICC = seg(0xe2, [...ascii("ICC_PROFILE\0"), 1, 1, 0, 0, 0, 0]);
const ADOBE = seg(0xee, [...ascii("Adobe"), 0, 100, 0, 0, 0, 0, 1]);
function jpeg(segments = [], trailer = []) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    JFIF,
    ...segments,
    seg(0xdb, [0, ...Array(64).fill(1)]), // quantisation table
    seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), // 8x8, one component
    seg(0xc4, [0x00, 1, ...Array(15).fill(0), 0x00]), // DC: one 1-bit code, "no difference"
    seg(0xc4, [0x10, 1, ...Array(15).fill(0), 0x00]), // AC: one 1-bit code, end of block
    seg(0xda, [1, 1, 0x00, 0, 63, 0]),
    Buffer.from([0x3f]), // DC "0", EOB "0", padded with 1s
    Buffer.from([0xff, 0xd9]),
    Buffer.from(trailer),
  ]);
}

// EXIF APP1 (big-endian TIFF) whose IFD0 points to a GPS IFD holding GPSLatitudeRef "N"
const GPS_TAG = [0x88, 0x25];
const EXIF_GPS = seg(0xe1, [
  ...ascii("Exif\0\0"),
  ...ascii("MM"), 0, 0x2a, 0, 0, 0, 8,
  0, 1, ...GPS_TAG, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, // IFD0: GPSInfo -> 26
  0, 1, 0, 1, 0, 2, 0, 0, 0, 2, ...ascii("N\0\0\0"), 0, 0, 0, 0, // GPS IFD: latitude ref N
]); // prettier-ignore
const XMP = seg(
  0xe1,
  ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta exif:GPSLatitude="51,30N"/>'),
);
const MPF = seg(0xe2, ascii("MPF\0MM"));
const COMMENT = seg(0xfe, ascii("taken at home"));

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const TIFF_GPS = EXIF_GPS.subarray(10); // the EXIF block without the JPEG marker and "Exif\0\0"

// A PNG chunk: length, type, data, CRC of type and data
function chunk(type, data = []) {
  const body = Buffer.concat([Buffer.from(ascii(type)), Buffer.from(data)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([length, body, crc]);
}

// The fixture PNG: a complete 1x1 greyscale image, with optional chunks before and after IDAT
const IHDR = chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
const SRGB = chunk("sRGB", [0]);
const GAMA = chunk("gAMA", [0, 0, 0xb1, 0x8f]);
const ACTL = chunk("acTL", [0, 0, 0, 1, 0, 0, 0, 0]);
function png(before = [], after = [], trailer = []) {
  return Buffer.concat([
    PNG.subarray(0, 8),
    IHDR,
    ...before,
    chunk("IDAT", zlib.deflateSync(Buffer.from([0, 0x80]))),
    ...after,
    chunk("IEND"),
    Buffer.from(trailer),
  ]);
}

// Checks every chunk's length and CRC and that the pixels inflate, as a decoder would
function decodePng(buffer) {
  const types = [];
  const idat = [];
  for (let i = 8; i < buffer.length;) {
    const length = buffer.readUInt32BE(i);
    const body = buffer.subarray(i + 4, i + 8 + length);
    expect(buffer.readUInt32BE(i + 8 + length)).toBe(zlib.crc32(body));
    const type = body.toString("latin1", 0, 4);
    types.push(type);
    if (type === "IDAT") idat.push(body.subarray(4));
    i += 12 + length;
  }
  expect(types[0]).toBe("IHDR");
  expect(types.at(-1)).toBe("IEND");
  expect([...zlib.inflateSync(Buffer.concat(idat))]).toEqual([0, 0x80]);
  return types;
}

const PNG_EXIF = chunk("eXIf", TIFF_GPS);
const PNG_XMP = chunk(
  "iTXt",
  ascii('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta exif:GPSLatitude="51,30N"/>'),
);
const PNG_TEXT = chunk("tEXt", ascii("Comment\0taken at home"));
const PNG_ZTXT = chunk("zTXt", [...ascii("Location\0\0"), ...zlib.deflateSync("51.5N")]);

// A WebP chunk: FourCC, little-endian size, data, a pad byte if the size is odd
function riffChunk(fourcc, data) {
  const body = Buffer.from(data);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  const pad = Buffer.alloc(body.length % 2);
  return Buffer.concat([Buffer.from(ascii(fourcc)), size, body, pad]);
}
function webp(chunks) {
  const body = Buffer.concat([Buffer.from(ascii("WEBP")), ...chunks]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from(ascii("RIFF")), size, body]);
}
// A 1x1 lossless image, its VP8X header (canvas 1x1) with the given flags, and metadata chunks
const VP8L = riffChunk("VP8L", Buffer.from("LwAAABAHEBERiIj+BwA=", "base64"));
const vp8x = (flags) => riffChunk("VP8X", [flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const ICCP = riffChunk("ICCP", ascii("fake profile"));
const WEBP_EXIF = riffChunk("EXIF", TIFF_GPS);
const WEBP_XMP = riffChunk("XMP ", ascii('<x:xmpmeta exif:GPSLatitude="51,30N"/>'));

// Checks the RIFF size and that the chunks tile the file exactly
function webpChunks(buffer) {
  expect(buffer.readUInt32LE(4)).toBe(buffer.length - 8);
  const fourccs = [];
  for (let i = 12; i < buffer.length;) {
    const size = buffer.readUInt32LE(i + 4);
    fourccs.push(buffer.toString("latin1", i, i + 4));
    i += 8 + size + (size % 2);
    expect(i).toBeLessThanOrEqual(buffer.length);
  }
  return fourccs;
}
const GIF = Buffer.from(ascii("GIF89a\x01\x00\x01\x00"));
const WEBP = Buffer.from([...ascii("RIFF"), 4, 0, 0, 0, ...ascii("WEBPVP8 ")]);

describe("detectImageType", () => {
  it("knows JPEG, PNG, WebP and GIF from their first bytes", () => {
    expect(img.detectImageType(jpeg())).toBe("jpeg");
    expect(img.detectImageType(PNG)).toBe("png");
    expect(img.detectImageType(WEBP)).toBe("webp");
    expect(img.detectImageType(GIF)).toBe("gif");
    expect(img.detectImageType(Buffer.from(ascii("GIF87a")))).toBe("gif");
  });

  it("refuses anything else, whatever it is called", () => {
    // say an HTML page or SVG uploaded as photo.jpg with type image/jpeg
    expect(img.detectImageType(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
    expect(
      img.detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeNull();
    expect(img.detectImageType(Buffer.from([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")]))).toBe(
      null,
    );
    expect(img.detectImageType(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(img.detectImageType(Buffer.alloc(0))).toBeNull();
    expect(img.detectImageType("GIF89a")).toBeNull();
  });
});

describe("imagesError", () => {
  it("allows up to four photos of up to 10 MB", () => {
    expect(img.imagesError([])).toBeNull();
    const big = Buffer.concat([PNG, Buffer.alloc(img.MAX_IMAGE_BYTES - PNG.length)]);
    expect(img.imagesError([big, PNG, GIF, WEBP].map((buffer) => ({ buffer })))).toBeNull();
  });

  it("refuses a fifth photo", () => {
    const five = Array.from({ length: 5 }, () => ({ buffer: PNG }));
    expect(img.imagesError(five)).toBe("Attach at most 4 photos.");
  });

  it("refuses a photo over 10 MB", () => {
    const big = Buffer.concat([PNG, Buffer.alloc(img.MAX_IMAGE_BYTES - PNG.length + 1)]);
    expect(img.imagesError([{ buffer: big }])).toBe("Each photo must be 10 MB or smaller.");
  });

  it("refuses a file that isn't one of the image types", () => {
    const renamed = { buffer: Buffer.from("%PDF-1.7"), name: "photo.jpg", type: "image/jpeg" };
    expect(img.imagesError([{ buffer: PNG }, renamed])).toBe(
      "Photos must be JPEG, PNG, WebP or GIF files.",
    );
  });
});

describe("stripJpegMetadata", () => {
  it("strips the EXIF GPS block from the fixture photo, leaving the same valid JPEG", () => {
    const photo = jpeg([EXIF_GPS]);
    expect(photo.includes(Buffer.from("Exif"))).toBe(true);
    const stripped = img.stripJpegMetadata(photo);
    expect(stripped.equals(jpeg())).toBe(true);
    expect(stripped.includes(Buffer.from("Exif"))).toBe(false);
    expect(stripped.includes(Buffer.from(GPS_TAG))).toBe(false);
    expect(img.detectImageType(stripped)).toBe("jpeg");
    expect(img.stripJpegMetadata(stripped).equals(stripped)).toBe(true);
  });

  it("strips XMP, MPF, comments and data after the end of the image", () => {
    const photo = jpeg([XMP, MPF, COMMENT, EXIF_GPS], ascii("ftypmp42 motion photo"));
    expect(img.stripJpegMetadata(photo).equals(jpeg())).toBe(true);
  });

  it("keeps the colour profile and Adobe segment", () => {
    const photo = jpeg([ICC, EXIF_GPS, ADOBE]);
    expect(img.stripJpegMetadata(photo).equals(jpeg([ICC, ADOBE]))).toBe(true);
  });

  it("copies scan data with stuffed bytes, restarts and later scans unchanged", () => {
    const scans = Buffer.concat([
      seg(0xda, [1, 1, 0x00, 0, 63, 0]),
      Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]),
      seg(0xc4, [0x10, 1, ...Array(15).fill(0), 0x00]),
      seg(0xda, [1, 1, 0x00, 1, 63, 0]),
      Buffer.from([0x78]),
    ]);
    const clean = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      JFIF,
      scans,
      Buffer.from([0xff, 0xd9]),
    ]);
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8]), EXIF_GPS, JFIF, scans]);
    const out = img.stripJpegMetadata(Buffer.concat([photo, Buffer.from([0xff, 0xd9])]));
    expect(out.equals(clean)).toBe(true);
  });

  it("throws on a truncated or broken JPEG", () => {
    const photo = jpeg([EXIF_GPS]);
    expect(() => img.stripJpegMetadata(photo.subarray(0, photo.length - 2))).toThrow();
    expect(() => img.stripJpegMetadata(photo.subarray(0, 30))).toThrow();
    expect(() =>
      img.stripJpegMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])),
    ).toThrow();
    expect(() => img.stripJpegMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 1, 0]))).toThrow();
    expect(() => img.stripJpegMetadata(PNG)).toThrow();
  });
});

describe("stripPngMetadata", () => {
  it("drops eXIf and text chunks, leaving the same PNG that still decodes", () => {
    const photo = png([PNG_EXIF, PNG_TEXT], [PNG_XMP, PNG_ZTXT]);
    expect(photo.includes(Buffer.from(GPS_TAG))).toBe(true);
    const stripped = img.stripPngMetadata(photo);
    expect(stripped.equals(png())).toBe(true);
    expect(stripped.includes(Buffer.from(GPS_TAG))).toBe(false);
    expect(stripped.includes(Buffer.from("GPSLatitude"))).toBe(false);
    expect(decodePng(stripped)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(img.stripPngMetadata(stripped).equals(stripped)).toBe(true);
  });

  it("keeps colour and animation chunks and drops data after IEND", () => {
    const photo = png([SRGB, PNG_EXIF, GAMA, ACTL], [PNG_TEXT], ascii("trailing"));
    const stripped = img.stripPngMetadata(photo);
    expect(stripped.equals(png([SRGB, GAMA, ACTL]))).toBe(true);
    expect(decodePng(stripped)).toEqual(["IHDR", "sRGB", "gAMA", "acTL", "IDAT", "IEND"]);
  });

  it("throws on a truncated or broken PNG", () => {
    const photo = png([PNG_EXIF]);
    expect(() => img.stripPngMetadata(photo.subarray(0, photo.length - 1))).toThrow();
    expect(() => img.stripPngMetadata(photo.subarray(0, 40))).toThrow();
    expect(() => img.stripPngMetadata(PNG)).toThrow();
    const huge = Buffer.from(photo);
    huge.writeUInt32BE(0xffffffff, 8 + IHDR.length); // the eXIf length
    expect(() => img.stripPngMetadata(huge)).toThrow();
    const noIhdr = Buffer.concat([PNG.subarray(0, 8), chunk("IEND")]);
    expect(() => img.stripPngMetadata(noIhdr)).toThrow();
    expect(() => img.stripPngMetadata(jpeg())).toThrow();
  });
});

describe("stripWebpMetadata", () => {
  it("drops EXIF and XMP, clears their VP8X flags and fixes the RIFF size", () => {
    const photo = webp([vp8x(0x20 | 0x08 | 0x04), ICCP, VP8L, WEBP_EXIF, WEBP_XMP]);
    expect(photo.includes(Buffer.from(GPS_TAG))).toBe(true);
    const stripped = img.stripWebpMetadata(photo);
    expect(stripped.equals(webp([vp8x(0x20), ICCP, VP8L]))).toBe(true);
    expect(stripped.includes(Buffer.from(GPS_TAG))).toBe(false);
    expect(stripped.includes(Buffer.from("GPSLatitude"))).toBe(false);
    expect(webpChunks(stripped)).toEqual(["VP8X", "ICCP", "VP8L"]);
    expect(img.detectImageType(stripped)).toBe("webp");
    expect(img.stripWebpMetadata(stripped).equals(stripped)).toBe(true);
    expect(photo[20]).toBe(0x2c); // the upload itself is left alone
  });

  it("keeps a simple WebP and drops data after the RIFF chunk", () => {
    const simple = webp([VP8L]);
    const withTrailer = Buffer.concat([simple, Buffer.from(ascii("trailing"))]);
    expect(img.stripWebpMetadata(withTrailer).equals(simple)).toBe(true);
  });

  it("throws on a truncated or broken WebP", () => {
    const photo = webp([vp8x(0x08), VP8L, WEBP_EXIF]);
    expect(() => img.stripWebpMetadata(photo.subarray(0, photo.length - 2))).toThrow();
    expect(() => img.stripWebpMetadata(WEBP)).toThrow();
    expect(() => img.stripWebpMetadata(webp([]))).toThrow();
    const bigChunk = Buffer.from(photo);
    bigChunk.writeUInt32LE(0xfffffff0, 16); // the VP8X size
    expect(() => img.stripWebpMetadata(bigChunk)).toThrow();
    expect(() => img.stripWebpMetadata(webp([VP8L, vp8x(0)]))).toThrow();
    expect(() => img.stripWebpMetadata(png())).toThrow();
  });
});

describe("imageFileName", () => {
  it("uses the slug, the position and the detected type", () => {
    expect(img.imageFileName("my-note", 1, "jpeg")).toBe("my-note-1.jpg");
    expect(img.imageFileName("my-note", 4, "webp")).toBe("my-note-4.webp");
  });
});

describe("imageLocation", () => {
  it("puts photos next to index.md in a page bundle, referred to by file name", () => {
    expect(img.imageLocation("content/my-note/index.md", date, "my-note-1.jpg")).toEqual({
      path: "content/my-note/my-note-1.jpg",
      src: "my-note-1.jpg",
    });
  });

  it("puts photos under static/images/{yyyy}/{mm}/{dd} for other layouts", () => {
    for (const notePath of ["content/2026/01/05/my-note.md", "content/posts/my-note.md"]) {
      expect(img.imageLocation(notePath, date, "my-note-1.png")).toEqual({
        path: "static/images/2026/01/05/my-note-1.png",
        src: "/images/2026/01/05/my-note-1.png",
      });
    }
  });

  it("gives the same location for the default settings as without any", () => {
    const defaults = { imageDir: "static/images", imageUrl: "/images" };
    const notePath = "content/posts/my-note.md";
    expect(img.imageLocation(notePath, date, "my-note-1.png", defaults)).toEqual(
      img.imageLocation(notePath, date, "my-note-1.png"),
    );
  });

  it("uses a custom photo folder and URL prefix", () => {
    const notePath = "_posts/2026-01-05-my-note.md";
    expect(
      img.imageLocation(notePath, date, "my-note-1.jpg", {
        imageDir: "assets/images",
        imageUrl: "/assets/images",
      }),
    ).toEqual({
      path: "assets/images/2026/01/05/my-note-1.jpg",
      src: "/assets/images/2026/01/05/my-note-1.jpg",
    });
    // A GitHub Pages project site, served under /<repo>/
    expect(
      img.imageLocation(notePath, date, "my-note-1.jpg", {
        imageDir: "assets/images",
        imageUrl: "/myrepo/assets/images",
      }),
    ).toEqual({
      path: "assets/images/2026/01/05/my-note-1.jpg",
      src: "/myrepo/assets/images/2026/01/05/my-note-1.jpg",
    });
  });

  it("ignores the photo folder and URL prefix in a page bundle", () => {
    const custom = { imageDir: "assets/images", imageUrl: "/myrepo/assets/images" };
    expect(img.imageLocation("content/my-note/index.md", date, "my-note-1.jpg", custom)).toEqual({
      path: "content/my-note/my-note-1.jpg",
      src: "my-note-1.jpg",
    });
  });
});

describe("prepareImages", () => {
  const where = { notePath: "content/my-note/index.md", date, slug: "my-note" };

  it("names files by slug and position, never the uploaded name, and strips every photo", () => {
    const images = [
      { buffer: jpeg([EXIF_GPS]), alt: "A cat", name: "IMG_0001.HEIC" },
      { buffer: png([PNG_EXIF]), name: "../../evil.jpg" },
      { buffer: webp([vp8x(0x08), VP8L, WEBP_EXIF]) },
      { buffer: GIF },
    ];
    expect(img.prepareImages(images, where)).toEqual({
      files: [
        {
          path: "content/my-note/my-note-1.jpg",
          src: "my-note-1.jpg",
          content: jpeg(),
          alt: "A cat",
          slot: 1,
        },
        {
          path: "content/my-note/my-note-2.png",
          src: "my-note-2.png",
          content: png(),
          alt: "",
          slot: 2,
        },
        {
          path: "content/my-note/my-note-3.webp",
          src: "my-note-3.webp",
          content: webp([vp8x(0), VP8L]),
          alt: "",
          slot: 3,
        },
        {
          path: "content/my-note/my-note-4.gif",
          src: "my-note-4.gif",
          content: GIF,
          alt: "",
          slot: 4,
        },
      ],
    });
  });

  it("puts photos in the given folder, linked with the given prefix, outside a page bundle", () => {
    const { files } = img.prepareImages([{ buffer: GIF }], {
      notePath: "_posts/2026-01-05-my-note.md",
      date,
      slug: "my-note",
      imageDir: "assets/images",
      imageUrl: "/myrepo/assets/images",
    });
    expect(files[0]).toMatchObject({
      path: "assets/images/2026/01/05/my-note-1.gif",
      src: "/myrepo/assets/images/2026/01/05/my-note-1.gif",
    });
  });

  it("keeps the composer slot each photo came from", () => {
    const { files } = img.prepareImages([{ buffer: GIF, slot: 3 }], where);
    expect(files[0]).toMatchObject({ src: "my-note-1.gif", slot: 3 });
  });

  it("returns the limit or type error, or a read error for a broken photo", () => {
    expect(img.prepareImages([{ buffer: PNG }], where)).toEqual({
      error: "One of the photos couldn't be read.",
    });
    expect(img.prepareImages([{ buffer: WEBP }], where)).toEqual({
      error: "One of the photos couldn't be read.",
    });
    expect(img.prepareImages([{ buffer: Buffer.from("hi") }], where)).toEqual({
      error: "Photos must be JPEG, PNG, WebP or GIF files.",
    });
    expect(img.prepareImages([{ buffer: jpeg().subarray(0, 20) }], where)).toEqual({
      error: "One of the photos couldn't be read.",
    });
  });
});

describe("withImages", () => {
  it("adds one image line per photo after the text", () => {
    const files = [
      { alt: "A cat", src: "my-note-1.jpg" },
      { alt: "", src: "my-note-2.png" },
    ];
    expect(img.withImages("Hello.", files)).toBe(
      "Hello.\n\n![A cat](my-note-1.jpg)\n\n![](my-note-2.png)",
    );
    expect(img.withImages("", files.slice(0, 1))).toBe("![A cat](my-note-1.jpg)");
    expect(img.withImages("Hello.", [])).toBe("Hello.");
  });

  it("escapes alt text so it can't break out of the brackets", () => {
    const files = [{ alt: "x](https://evil.example)\n\n<script>`[y]\\", src: "a.jpg" }];
    expect(img.withImages("", files)).toBe(
      "![x\\](https://evil.example) \\<script\\>\\`\\[y\\]\\\\](a.jpg)",
    );
    expect(img.escapeAlt(undefined)).toBe("");
  });

  const cat = { alt: "A cat", src: "c.jpg", slot: 1 };
  const dog = { alt: "A dog", src: "d.jpg", slot: 2 };

  it("puts photos where the body references them, in order", () => {
    const text = "Intro.\n\n![](photo:1)\n\nMiddle.\n\n![](photo:2)\n\nEnd.";
    expect(img.withImages(text, [cat, dog])).toBe(
      "Intro.\n\n![A cat](c.jpg)\n\nMiddle.\n\n![A dog](d.jpg)\n\nEnd.",
    );
  });

  it("follows the references out of order and repeats a photo referenced twice", () => {
    const text = "![](photo:2)\n\nThen ![x](photo:1) and again ![y](photo:1).";
    expect(img.withImages(text, [cat, dog])).toBe(
      "![A dog](d.jpg)\n\nThen ![A cat](c.jpg) and again ![A cat](c.jpg).",
    );
  });

  it("appends the photos the body doesn't reference", () => {
    expect(img.withImages("![](photo:2)\n\nText.", [cat, dog])).toBe(
      "![A dog](d.jpg)\n\nText.\n\n![A cat](c.jpg)",
    );
  });

  it("removes a reference to a slot with no photo", () => {
    expect(img.withImages("Before.\n\n![gone](photo:3)\n\nAfter.", [cat])).toBe(
      "Before.\n\nAfter.\n\n![A cat](c.jpg)",
    );
    expect(img.withImages("Only ![x](photo:4) text.", [])).toBe("Only text.");
  });

  it("uses the slot's alt field, escaped, and ignores the text in the brackets", () => {
    const files = [{ alt: "a [b] <c>", src: "x.png", slot: 4 }];
    expect(img.withImages("![something else entirely](photo:4)", files)).toBe(
      "![a \\[b\\] \\<c\\>](x.png)",
    );
  });

  it("matches a slot by its number, not the photo's position", () => {
    const third = { alt: "Third", src: "t.jpg", slot: 3 };
    expect(img.withImages("![](photo:3)\n\n![](photo:1)", [third])).toBe("![Third](t.jpg)");
  });
});

describe("stripPhotoRefs", () => {
  it("leaves text without references unchanged", () => {
    const text = "  One.\n\n\n\nTwo with ![a real image](https://x.example/a.png)  \n";
    expect(img.stripPhotoRefs(text)).toBe(text);
    expect(img.stripPhotoRefs(undefined)).toBe("");
  });

  it("removes a reference at the start, middle and end, collapsing the blank lines", () => {
    expect(img.stripPhotoRefs("![a](photo:1)\n\nHello.")).toBe("Hello.");
    expect(img.stripPhotoRefs("Hello.\n\n![a](photo:1)\n\nWorld.")).toBe("Hello.\n\nWorld.");
    expect(img.stripPhotoRefs("Hello.\n\n![a](photo:1)\n")).toBe("Hello.");
    expect(img.stripPhotoRefs("Hello.\n\n\n![a](photo:1)\n\n\n![b](photo:2)\n\nWorld.")).toBe(
      "Hello.\n\nWorld.",
    );
  });

  it("joins the lines around a reference that had no blank line next to it", () => {
    expect(img.stripPhotoRefs("Line one\n![a](photo:1)\nline two")).toBe("Line one\nline two");
  });

  it("removes a reference inside a line, leaving one space", () => {
    expect(img.stripPhotoRefs("See ![a](photo:1) here and ![b](photo:2)")).toBe("See here and");
  });

  it("keeps blank lines that weren't next to a reference", () => {
    expect(img.stripPhotoRefs("A.\n\n\nB.\n\n![a](photo:1)")).toBe("A.\n\n\nB.");
  });

  it("exports the reference pattern for the composer to mirror", () => {
    expect("![x](photo:2)".replace(img.PHOTO_REF_PATTERN, "<$1>")).toBe("<2>");
    expect("![x](https://e.example/photo:2)".match(img.PHOTO_REF_PATTERN)).toBeNull();
  });
});
