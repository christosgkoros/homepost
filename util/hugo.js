const { formatTags, noteSlug } = require("./formatting");
const { notePath } = require("./publishing");
const { prepareImages, withImages } = require("./images");
// Called through the module object so tests can replace commitFiles
const github = require("./github");

// JSON strings are valid YAML double-quoted scalars once the characters YAML treats as
// non-printable or as line breaks (DEL, C1 controls, U+2028/9, BOM, U+FFFE/F) are escaped too
function yamlString(text) {
  return JSON.stringify(text).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// JSON strings and string arrays are valid TOML values and escape quotes, backslashes and newlines.
// An untitled note has no title line.
function formatOutput(data, isDraft, format = "toml") {
  const body = `${data.note}
`;
  if (format === "yaml") {
    const title = data.title ? `title: ${yamlString(data.title)}\n` : "";
    return `---
${title}date: ${yamlString(data.date.toISOString())}
tags: [${formatTags(data.tags).map(yamlString).join(", ")}]
draft: ${isDraft}
---
${body}`;
  }
  const title = data.title ? `  title = ${JSON.stringify(data.title)}\n` : "";
  return `+++
${title}  date = ${JSON.stringify(data.date.toISOString())}
  tags = ${JSON.stringify(formatTags(data.tags))}
  draft = ${isDraft}
+++
${body}`;
}

// An error whose message is meant for the writer: a photo that was refused
class ImageError extends Error {}

// target is { repo, token, author, branch }, see github.commitFiles.
// publishing is { contentDir, pathTemplate, frontMatter, draft }, see util/publishing.js
// publishingSettings. images is [{ buffer, alt }]: each is checked and stripped by
// util/images.js, linked at the end of the note, and committed with it in the same commit.
// A refused photo throws an ImageError before anything is sent to GitHub.
async function publishNote(data, target, publishing, images = []) {
  const { contentDir, pathTemplate, frontMatter, draft } = publishing;
  const path = notePath(contentDir, pathTemplate, data.date, data.title, data.note);
  const slug = noteSlug(data.title, data.note, data.date);
  const { files = [], error } = images.length
    ? prepareImages(images, { notePath: path, date: data.date, slug })
    : {};
  if (error) throw new ImageError(error);
  const note = { ...data, note: withImages(data.note, files) };
  return github.commitFiles(
    [
      { path, content: formatOutput(note, draft, frontMatter) },
      ...files.map((file) => ({ path: file.path, content: file.content })),
    ],
    data.title || "Add an untitled note",
    target,
  );
}

module.exports = publishNote;
module.exports.publishNote = publishNote;
module.exports.formatOutput = formatOutput;
module.exports.ImageError = ImageError;
