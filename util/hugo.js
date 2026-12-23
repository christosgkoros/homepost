const { formatTags } = require("./formatting");
const { notePath } = require("./publishing");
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

// target is { repo, token, author, branch }, see github.commitFiles.
// publishing is { contentDir, pathTemplate, frontMatter, draft }, see util/publishing.js
// publishingSettings.
async function publishNote(data, target, publishing) {
  const { contentDir, pathTemplate, frontMatter, draft } = publishing;
  return github.commitFiles(
    [
      {
        path: notePath(contentDir, pathTemplate, data.date, data.title, data.note),
        content: formatOutput(data, draft, frontMatter),
      },
    ],
    data.title || "Add an untitled note",
    target,
  );
}

module.exports = publishNote;
module.exports.publishNote = publishNote;
module.exports.formatOutput = formatOutput;
