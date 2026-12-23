import { createRequire } from "node:module";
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
});

describe("prepareImages", () => {
  const where = { notePath: "content/my-note/index.md", date, slug: "my-note" };

  it("names files by slug and position, never the uploaded name, and strips JPEGs", () => {
    const images = [
      { buffer: jpeg([EXIF_GPS]), alt: "A cat", name: "IMG_0001.HEIC" },
      { buffer: PNG, name: "../../evil.jpg" },
    ];
    expect(img.prepareImages(images, where)).toEqual({
      files: [
        {
          path: "content/my-note/my-note-1.jpg",
          src: "my-note-1.jpg",
          content: jpeg(),
          alt: "A cat",
        },
        { path: "content/my-note/my-note-2.png", src: "my-note-2.png", content: PNG, alt: "" },
      ],
    });
  });

  it("returns the limit or type error, or a read error for a broken JPEG", () => {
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
});
