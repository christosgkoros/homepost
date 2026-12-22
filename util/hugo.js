const { createDatePath, formatTitle, formatTags } = require("./formatting");
const config = require("../config");
// Called through the module object so tests can replace commitFile
const github = require("./github");

// JSON strings and string arrays are valid TOML values and escape quotes, backslashes and newlines
function formatOutput(data, isDraft) {
  return `+++
  title = ${JSON.stringify(data.title)}
  date = ${JSON.stringify(data.date.toISOString())}
  tags = ${JSON.stringify(formatTags(data.tags))}
  draft = ${isDraft}
+++
${data.note}

${data.source}
`;
}

// target is { repo, token, author }, see github.commitFile
async function publishNote(data, target) {
  const NOTES_LOCATION = "content/notes";
  const DRAFT_MODE = config.hugo_draft_mode === "true";

  const datePath = createDatePath(data.date);

  const output = formatOutput(data, DRAFT_MODE);

  const formattedTitle = formatTitle(data.title);

  return github.commitFile(
    `${NOTES_LOCATION}/${datePath}/${formattedTitle}.md`,
    output,
    data.title,
    target,
  );
}

module.exports = publishNote;
module.exports.publishNote = publishNote;
module.exports.formatOutput = formatOutput;
