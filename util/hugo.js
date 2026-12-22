const { formatTags } = require("./formatting");
const { notePath } = require("./publishing");
// Called through the module object so tests can replace commitFile
const github = require("./github");

// JSON strings are valid YAML double-quoted scalars once the characters YAML treats as
// non-printable or as line breaks (DEL, C1 controls, U+2028/9, BOM, U+FFFE/F) are escaped too
function yamlString(text) {
  return JSON.stringify(text).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// JSON strings and string arrays are valid TOML values and escape quotes, backslashes and newlines
function formatOutput(data, isDraft, format = "toml") {
  const body = `${data.note}

${data.source}
`;
  if (format === "yaml") {
    return `---
title: ${yamlString(data.title)}
date: ${yamlString(data.date.toISOString())}
tags: [${formatTags(data.tags).map(yamlString).join(", ")}]
draft: ${isDraft}
---
${body}`;
  }
  return `+++
  title = ${JSON.stringify(data.title)}
  date = ${JSON.stringify(data.date.toISOString())}
  tags = ${JSON.stringify(formatTags(data.tags))}
  draft = ${isDraft}
+++
${body}`;
}

// target is { repo, token, author, branch }, see github.commitFile.
// publishing is { contentDir, pathTemplate, frontMatter, draft }, see util/publishing.js
// publishingSettings.
async function publishNote(data, target, publishing) {
  const { contentDir, pathTemplate, frontMatter, draft } = publishing;
  return github.commitFile(
    notePath(contentDir, pathTemplate, data.date, data.title),
    formatOutput(data, draft, frontMatter),
    data.title,
    target,
  );
}

module.exports = publishNote;
module.exports.publishNote = publishNote;
module.exports.formatOutput = formatOutput;
