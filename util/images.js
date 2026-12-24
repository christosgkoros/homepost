const { createDatePath } = require("./formatting");
const { DEFAULT_IMAGE_DIR, DEFAULT_IMAGE_URL } = require("./publishing");

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// The accepted types, by what their first bytes say, never by file name or declared type
const IMAGE_TYPES = {
  jpeg: { ext: "jpg", mime: "image/jpeg" },
  png: { ext: "png", mime: "image/png" },
  webp: { ext: "webp", mime: "image/webp" },
  gif: { ext: "gif", mime: "image/gif" },
};

const startsWith = (buffer, bytes, offset = 0) =>
  buffer.length >= offset + bytes.length && bytes.every((b, i) => buffer[offset + i] === b);
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

// "jpeg", "png", "webp", "gif", or null for anything else
function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(buffer, ascii("RIFF")) && startsWith(buffer, ascii("WEBP"), 8)) return "webp";
  if (startsWith(buffer, ascii("GIF87a")) || startsWith(buffer, ascii("GIF89a"))) return "gif";
  return null;
}

// images: [{ buffer }]. A message for the first problem, or null.
function imagesError(images) {
  if (images.length > MAX_IMAGES) return `Attach at most ${MAX_IMAGES} photos.`;
  if (images.some(({ buffer }) => !detectImageType(buffer))) {
    return "Photos must be JPEG, PNG, WebP or GIF files.";
  }
  if (images.some(({ buffer }) => buffer.length > MAX_IMAGE_BYTES)) {
    return "Each photo must be 10 MB or smaller.";
  }
  return null;
}

const isStandalone = (marker) => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);

// APPn and COM segments carry metadata (EXIF and its GPS block, XMP, MPF, Photoshop IPTC,
// comments). Kept: APP0 (JFIF), the ICC colour profile and Adobe APP14, which decoders need to
// show the colours right and hold nothing about the photo or where it was taken.
function keepSegment(marker, segment) {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0) return true;
  if (marker === 0xe2) return startsWith(segment, ascii("ICC_PROFILE\0"), 4);
  if (marker === 0xee) return startsWith(segment, ascii("Adobe"), 4);
  return false;
}

function invalid() {
  return new Error("Not a valid JPEG");
}

// Walks the JPEG's segments and copies all but the metadata ones; anything after the end-of-image
// marker (such as a phone's appended video) is dropped. Throws on a truncated or malformed file.
function stripJpegMetadata(buffer) {
  if (detectImageType(buffer) !== "jpeg") throw invalid();
  const out = [buffer.subarray(0, 2)];
  let i = 2;
  for (;;) {
    if (buffer[i] !== 0xff) throw invalid();
    while (buffer[i + 1] === 0xff) i++; // fill bytes before a marker
    const marker = buffer[i + 1];
    if (marker === undefined || marker === 0x00 || marker === 0xd8) throw invalid();
    if (marker === 0xd9) {
      out.push(buffer.subarray(i, i + 2));
      return Buffer.concat(out);
    }
    if (isStandalone(marker)) {
      out.push(buffer.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > buffer.length) throw invalid();
    const end = i + 2 + buffer.readUInt16BE(i + 2);
    if (end < i + 4 || end > buffer.length) throw invalid();
    const segment = buffer.subarray(i, end);
    if (keepSegment(marker, segment)) out.push(segment);
    i = end;
    if (marker === 0xda) {
      // Entropy-coded scan data runs to the next marker that isn't a stuffed 0xFF00 or a restart
      let j = i;
      for (;;) {
        j = buffer.indexOf(0xff, j);
        if (j < 0 || j + 1 >= buffer.length) throw invalid();
        const next = buffer[j + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) j += 2;
        else break;
      }
      out.push(buffer.subarray(i, j));
      i = j;
    }
  }
}

// PNG text chunks (tEXt, zTXt, iTXt, which hold XMP and comments) and eXIf carry metadata. Every
// other chunk is kept: the image itself, colour (iCCP, sRGB, gAMA, cHRM) and animation (acTL,
// fcTL, fdAT). Each chunk is a 4-byte length, a 4-byte type, the data and a 4-byte CRC.
const PNG_METADATA_CHUNKS = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);

// Walks the PNG's chunks and copies all but the metadata ones; anything after IEND is dropped.
// Throws on a truncated or malformed file.
function stripPngMetadata(buffer) {
  const invalidPng = () => new Error("Not a valid PNG");
  if (detectImageType(buffer) !== "png") throw invalidPng();
  const out = [buffer.subarray(0, 8)];
  let i = 8;
  for (;;) {
    if (i + 12 > buffer.length) throw invalidPng();
    const length = buffer.readUInt32BE(i);
    const type = buffer.toString("latin1", i + 4, i + 8);
    const end = i + 12 + length;
    if (length > 0x7fffffff || end > buffer.length || !/^[A-Za-z]{4}$/.test(type)) {
      throw invalidPng();
    }
    if ((i === 8) !== (type === "IHDR")) throw invalidPng();
    if (!PNG_METADATA_CHUNKS.has(type)) out.push(buffer.subarray(i, end));
    i = end;
    if (type === "IEND") return Buffer.concat(out);
  }
}

// WebP flags in the first byte of a VP8X chunk's data, which say which chunks follow
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

// Walks the WebP's RIFF chunks and drops EXIF and "XMP ", then clears their VP8X flags and sets
// the RIFF size to match; anything after the RIFF data is dropped. Each chunk is a 4-byte FourCC,
// a 4-byte little-endian size and the data, padded to an even length. Throws on a broken file.
function stripWebpMetadata(buffer) {
  const invalidWebp = () => new Error("Not a valid WebP");
  if (detectImageType(buffer) !== "webp" || buffer.length < 12) throw invalidWebp();
  const riffEnd = 8 + buffer.readUInt32LE(4);
  if (riffEnd > buffer.length || riffEnd % 2 !== 0 || riffEnd <= 12) throw invalidWebp();
  const chunks = [];
  let i = 12;
  while (i < riffEnd) {
    if (i + 8 > riffEnd) throw invalidWebp();
    const fourcc = buffer.toString("latin1", i, i + 4);
    const size = buffer.readUInt32LE(i + 4);
    const end = i + 8 + size + (size % 2);
    if (end > riffEnd) throw invalidWebp();
    if (fourcc === "VP8X") {
      if (i !== 12 || size < 10) throw invalidWebp();
      const vp8x = Buffer.from(buffer.subarray(i, end)); // a copy, so the upload isn't changed
      vp8x[8] &= ~(VP8X_EXIF | VP8X_XMP);
      chunks.push(vp8x);
    } else if (fourcc !== "EXIF" && fourcc !== "XMP ") {
      chunks.push(buffer.subarray(i, end));
    }
    i = end;
  }
  const header = Buffer.from(buffer.subarray(0, 12));
  header.writeUInt32LE(4 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4);
  return Buffer.concat([header, ...chunks]);
}

// GIF has no EXIF block (nor XMP in practice from phones and screenshots), so it is kept as is
const STRIPPERS = {
  jpeg: stripJpegMetadata,
  png: stripPngMetadata,
  webp: stripWebpMetadata,
  gif: (buffer) => buffer,
};

// Made from the note's slug and the photo's 1-based position, never the uploaded name
function imageFileName(slug, number, type) {
  return `${slug}-${number}.${IMAGE_TYPES[type].ext}`;
}

// Where a photo goes in the repo and how the note refers to it. A page bundle (…/index.md) keeps
// it next to index.md; any other layout puts it under <imageDir>/{yyyy}/{mm}/{dd}/, linked as
// <imageUrl>/{yyyy}/{mm}/{dd}/ (util/publishing.js publishingSettings, by default static/images
// and /images).
function imageLocation(
  notePath,
  date,
  fileName,
  { imageDir = DEFAULT_IMAGE_DIR, imageUrl = DEFAULT_IMAGE_URL } = {},
) {
  if (notePath.endsWith("/index.md")) {
    return { path: `${notePath.slice(0, -"index.md".length)}${fileName}`, src: fileName };
  }
  const datePath = createDatePath(date);
  return {
    path: `${imageDir}/${datePath}/${fileName}`,
    src: `${imageUrl}/${datePath}/${fileName}`,
  };
}

// images: [{ buffer, alt, slot? }]. Either { error } or
// { files: [{ path, content, src, alt, slot }] }, with JPEG, PNG and WebP metadata stripped, ready
// for github.js commitFiles and withImages. slot is the composer's photo slot, which the body
// references as photo:<slot>; without one it is the photo's 1-based position. imageDir and
// imageUrl are as in imageLocation.
function prepareImages(images, { notePath, date, slug, imageDir, imageUrl }) {
  const error = imagesError(images);
  if (error) return { error };
  try {
    const files = images.map(({ buffer, alt, slot }, index) => {
      const type = detectImageType(buffer);
      const content = STRIPPERS[type](buffer);
      const fileName = imageFileName(slug, index + 1, type);
      const location = imageLocation(notePath, date, fileName, { imageDir, imageUrl });
      return { ...location, content, alt: alt || "", slot: slot ?? index + 1 };
    });
    return { files };
  } catch {
    return { error: "One of the photos couldn't be read." };
  }
}

// Backslash-escapes what could end the alt text or start a code span or tag; one line only
function escapeAlt(alt) {
  return String(alt ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\[\]`<>]/g, "\\$&");
}

// A reference to the composer's photo slot <n> in the body: ![any text](photo:<n>). The text in
// the brackets is ignored: the slot's alt field is the alt text. public/javascripts/composer.js
// mirrors this pattern, so keep the two the same.
const PHOTO_REF_PATTERN = /!\[[^\]\n]*\]\(photo:(\d+)\)/g;

const isBlank = (line) => /^[ \t]*$/.test(line);

// Replaces each photo reference with markdownFor(n), or removes it when that returns null. A line
// that held only removed references goes, and so do the extra blank lines around it: one blank
// line is left between paragraphs, none at the start or end. Lines without a removed reference
// are kept exactly as they were.
function replacePhotoRefs(text, markdownFor) {
  const source = String(text ?? "");
  if (!source.match(PHOTO_REF_PATTERN)) return source;
  const around = new RegExp(`([ \\t]*)${PHOTO_REF_PATTERN.source}([ \\t]*)`, "g");
  const lines = source.split("\n").map((line) => {
    let removed = false;
    const replaced = line.replace(around, (match, before, n, after) => {
      const markdown = markdownFor(Number(n));
      if (markdown != null) return `${before}${markdown}${after}`;
      removed = true;
      return before && after ? " " : "";
    });
    return { text: replaced, removed: removed && isBlank(replaced) };
  });

  const out = [];
  for (let i = 0; i < lines.length;) {
    if (!lines[i].removed && !isBlank(lines[i].text)) {
      out.push(lines[i++].text);
      continue;
    }
    // A run of blank lines, some of which may have held only removed references
    let j = i;
    while (j < lines.length && (lines[j].removed || isBlank(lines[j].text))) j++;
    const run = lines.slice(i, j);
    if (!run.some((line) => line.removed)) out.push(...run.map((line) => line.text));
    else if (i > 0 && j < lines.length && run.some((line) => !line.removed)) out.push("");
    i = j;
  }
  return out.join("\n");
}

// The body as it is shared anywhere but the committed file (Mastodon, Bluesky, their counters,
// the AI prompt): every photo reference removed, and the blank lines around it collapsed
function stripPhotoRefs(text) {
  return replacePhotoRefs(text, () => null);
}

const imageMarkdown = ({ alt, src }) => `![${escapeAlt(alt)}](${src})`;

// The note's text with each photo:<n> reference replaced by that slot's ![alt](src), at every
// reference; a reference to a slot without a photo is removed. Photos the text doesn't reference
// follow it, one paragraph each. A file without a slot is in the slot of its 1-based position.
function withImages(text, files) {
  const slotted = files.map((file, index) => ({ ...file, slot: file.slot ?? index + 1 }));
  const referenced = new Set();
  const body = replacePhotoRefs(text, (n) => {
    const file = slotted.find(({ slot }) => slot === n);
    if (!file) return null;
    referenced.add(file);
    return imageMarkdown(file);
  });
  const rest = slotted.filter((file) => !referenced.has(file)).map(imageMarkdown);
  return [body, ...rest].filter(Boolean).join("\n\n");
}

module.exports = {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  IMAGE_TYPES,
  detectImageType,
  imagesError,
  stripJpegMetadata,
  stripPngMetadata,
  stripWebpMetadata,
  imageFileName,
  imageLocation,
  prepareImages,
  escapeAlt,
  PHOTO_REF_PATTERN,
  stripPhotoRefs,
  withImages,
};
