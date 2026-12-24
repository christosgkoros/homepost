const { formatTags, noteSlug, noteExcerpt } = require("./formatting");
const {
  notePath,
  publishingSettings,
  DATE_KEYS,
  TAGS_KEYS,
  DESCRIPTION_KEYS,
} = require("./publishing");
const { prepareImages, withImages, detectImageType, IMAGE_TYPES } = require("./images");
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

// The front matter line that keeps a draft off the site, or none. Hugo always writes its draft
// key. Jekyll has no draft key: a draft gets published: false and a published note no line, and
// the file stays in its content folder (not _drafts/) so publishing it later is a one-line edit.
// Hexo does the same: its front matter docs list published, and it leaves out unpublished posts.
// An Eleventy site that leaves out draft: true pages (siteSkipsDrafts) gets draft: true or
// draft: false, which eleventy-base-blog's data schema (a boolean or nothing) accepts; any other
// Eleventy site, like other sites, gets no line at all.
function draftLine(isDraft, generator, format, siteSkipsDrafts = false) {
  let field;
  if (generator === "hugo" || (generator === "eleventy" && siteSkipsDrafts)) {
    field = ["draft", isDraft];
  } else if ((generator === "jekyll" || generator === "hexo") && isDraft) {
    field = ["published", false];
  } else return "";
  const [key, value] = field;
  return format === "yaml" ? `${key}: ${value}\n` : `  ${key} = ${value}\n`;
}

// The extra front matter lines (util/publishing.js parseFrontMatterFields), in their saved order.
// Keys were checked against a plain pattern; strings and list items go through the same escaping
// as the title, so a value can't leave its quotes or add keys. A key that doesn't match the
// pattern is skipped, should one ever reach the database another way.
function extraLines(fields, format) {
  return fields
    .filter(({ key }) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key))
    .map(({ key, value }) => {
      if (format === "yaml") {
        const shown =
          typeof value === "boolean"
            ? String(value)
            : Array.isArray(value)
              ? `[${value.map((item) => yamlString(String(item))).join(", ")}]`
              : yamlString(String(value));
        return `${key}: ${shown}\n`;
      }
      const shown =
        typeof value === "boolean"
          ? String(value)
          : JSON.stringify(Array.isArray(value) ? value.map(String) : String(value));
      return `  ${key} = ${shown}\n`;
    })
    .join("");
}

// JSON strings and string arrays are valid TOML values and escape quotes, backslashes and newlines.
// An untitled note has no title line. generator is "hugo" (the default), "jekyll", "eleventy",
// "hexo" or "other". extraFields are written after Homepost's own keys, see extraLines. options are
// { siteSkipsDrafts, dateKey, tagsKey }: the Eleventy setting (see draftLine), and the key names
// for the date and the tags (util/publishing.js DATE_KEYS, TAGS_KEYS), "none" writing no tags,
// and descriptionKey (DESCRIPTION_KEYS), null writing no description (see noteExcerpt).
function formatOutput(
  data,
  isDraft,
  format = "toml",
  generator = "hugo",
  extraFields = [],
  { siteSkipsDrafts = false, dateKey = "date", tagsKey = "tags", descriptionKey = null } = {},
) {
  const body = `${data.note}
`;
  const draft = draftLine(isDraft, generator, format, siteSkipsDrafts);
  const extra = extraLines(extraFields, format);
  // Key names are written as they are, so only the offered ones are; anything else is the default
  if (!DATE_KEYS.includes(dateKey)) dateKey = "date";
  if (!TAGS_KEYS.includes(tagsKey)) tagsKey = "tags";
  const hasTags = tagsKey !== "none";
  // The description, after the title, is the note's first sentence in plain text
  const description = DESCRIPTION_KEYS.includes(descriptionKey) ? noteExcerpt(data.note) : null;
  if (format === "yaml") {
    const title = data.title ? `title: ${yamlString(data.title)}\n` : "";
    const desc = description === null ? "" : `${descriptionKey}: ${yamlString(description)}\n`;
    const tags = hasTags
      ? `${tagsKey}: [${formatTags(data.tags).map(yamlString).join(", ")}]\n`
      : "";
    return `---
${title}${desc}${dateKey}: ${yamlString(data.date.toISOString())}
${tags}${draft}${extra}---
${body}`;
  }
  const title = data.title ? `  title = ${JSON.stringify(data.title)}\n` : "";
  const desc = description === null ? "" : `  ${descriptionKey} = ${JSON.stringify(description)}\n`;
  const tags = hasTags ? `  ${tagsKey} = ${JSON.stringify(formatTags(data.tags))}\n` : "";
  return `+++
${title}${desc}  ${dateKey} = ${JSON.stringify(data.date.toISOString())}
${tags}${draft}${extra}+++
${body}`;
}

// An error whose message is meant for the writer: a photo that was refused
class ImageError extends Error {}

// target is { repo, token, author, branch }, see github.commitFiles.
// publishing is { generator, contentDir, pathTemplate, frontMatter, draft, imageDir, imageUrl,
// extraFrontMatter, siteSkipsDrafts, dateKey, tagsKey, descriptionKey }, see util/publishing.js publishingSettings. images is [{ buffer, alt }]: each
// is checked and stripped by util/images.js, linked at the end of the note, and committed with it
// in the same commit. A refused photo throws an ImageError before anything is sent to GitHub.
// Once committed, onPhotos gets the photos as committed (metadata stripped), for sharing:
// [{ bytes, type, alt }] with type the detected MIME type.
async function publishNote(data, target, publishing, images = [], { onPhotos } = {}) {
  const { generator, contentDir, pathTemplate, frontMatter, draft, imageDir, imageUrl } =
    publishing;
  const extraFields = publishing.extraFrontMatter || [];
  const path = notePath(contentDir, pathTemplate, data.date, data.title, data.note);
  const slug = noteSlug(data.title, data.note, data.date);
  const { files = [], error } = images.length
    ? prepareImages(images, { notePath: path, date: data.date, slug, imageDir, imageUrl })
    : {};
  if (error) throw new ImageError(error);
  const note = { ...data, note: withImages(data.note, files) };
  const result = await github.commitFiles(
    [
      {
        path,
        content: formatOutput(note, draft, frontMatter, generator, extraFields, {
          siteSkipsDrafts: publishing.siteSkipsDrafts,
          dateKey: publishing.dateKey,
          tagsKey: publishing.tagsKey,
          descriptionKey: publishing.descriptionKey,
        }),
      },
      ...files.map((file) => ({ path: file.path, content: file.content })),
    ],
    data.title || "Add an untitled note",
    target,
  );
  onPhotos?.(
    files.map(({ content, alt }) => ({
      bytes: content,
      type: IMAGE_TYPES[detectImageType(content)].mime,
      alt,
    })),
  );
  return result;
}

// The landing page's sample: the hero's note as publishNote writes it with the default settings,
// so the page can't drift from the real path and front matter
function sampleNoteFile() {
  const { contentDir, pathTemplate, frontMatter, draft } = publishingSettings(null, {});
  const data = {
    title: "Squeaky gate fixed",
    note: "Finally fixed the squeaky gate. Two screws and a bit of oil.",
    tags: "home diy",
    date: new Date(2026, 4, 12, 9, 30),
  };
  return {
    path: notePath(contentDir, pathTemplate, data.date, data.title, data.note),
    content: formatOutput(data, draft, frontMatter),
  };
}

module.exports = publishNote;
module.exports.sampleNoteFile = sampleNoteFile;
module.exports.publishNote = publishNote;
module.exports.formatOutput = formatOutput;
module.exports.ImageError = ImageError;
