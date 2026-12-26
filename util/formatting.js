// Trim leading and trailing - in linear time (a regex like /^-+|-+$/ backtracks on long runs)
function trimDashes(text) {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === "-") start++;
  while (end > start && text[end - 1] === "-") end--;
  return text.slice(start, end);
}

function formatTitle(title) {
  let formattedTitle = title
    .toLowerCase()
    .replace(/'/g, "") //Remove '
    .replace(/[^\p{L}\p{N}]+/gu, "-"); //Replace whitespace and symbols (incl. / and .) with -
  return trimDashes(formattedTitle);
}

function applyLeadingZero(dateOrMonth) {
  if (dateOrMonth < 10) {
    dateOrMonth = `0${dateOrMonth}`;
  }
  return dateOrMonth;
}

function createDatePath(date) {
  let year = date.getFullYear();
  let month = date.getMonth() + 1;
  month = applyLeadingZero(month);
  let day = date.getDate();
  day = applyLeadingZero(day);
  return `${year}/${month}/${day}`;
}

// A tag needs at least one letter or digit: one that is only emoji or punctuation slugifies to
// nothing, which fails a Zola build, and is never a usable hashtag
function isUsableTag(tag) {
  return /[\p{L}\p{N}]/u.test(tag);
}

function formatTags(tags) {
  return tags.split(/\s+/).filter(isUsableTag);
}

// The time a note was written as HHmmss, in the same time zone as createDatePath
function timeSlug(date) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(applyLeadingZero).join("");
}

const SLUG_WORDS = 6;

// A titled note's slug comes from its title. An untitled one's comes from its first words with
// the time appended (always, so the same words on the same day never overwrite an earlier note),
// or from the time alone when those words give no slug (a note that is only emoji, say). A title
// with no letters or digits (such as "!!!" or "🙂") gives no slug, so it counts as untitled here:
// otherwise every such note on a day would share one path and overwrite the last.
function noteSlug(title, note, date) {
  const titleSlug = title ? formatTitle(title) : "";
  if (titleSlug) return titleSlug;
  const words = (note || "").trim().split(/\s+/).slice(0, SLUG_WORDS).join(" ");
  const slug = formatTitle(words);
  return slug ? `${slug}-${timeSlug(date)}` : timeSlug(date);
}

const EXCERPT_MAX = 160;

// The note's text without Markdown: images (photo:<n> references too) and HTML tags removed,
// links reduced to their text, heading, quote and emphasis markers removed (an _ inside a word,
// as in snake_case, stays), whitespace collapsed. Each pattern is linear: no nested repeats.
function plainText(markdown) {
  return String(markdown ?? "")
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/<[^<>\n]*>/g, " ")
    .replace(/^[ \t]*(?:#{1,6}|>)[ \t]*/gm, "")
    .replace(/[*~`]+/g, "")
    .replace(/(^|[^\p{L}\p{N}])_+/gu, "$1")
    .replace(/_+(?![\p{L}\p{N}])/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

// A short plain-text description of a note for its front matter: the first sentence (up to . ! or
// ? followed by a space or the end), or at most EXCERPT_MAX characters cut at a word boundary
// with …. Lengths count code points, so an emoji is never split. A note with no text (only
// photos) gives "".
function noteExcerpt(markdown) {
  const text = plainText(markdown);
  const end = /[.!?]+(?=\s|$)/.exec(text);
  const sentence = end ? text.slice(0, end.index + end[0].length) : text;
  const chars = Array.from(sentence);
  if (chars.length <= EXCERPT_MAX) return sentence;
  let cut = chars.slice(0, EXCERPT_MAX - 1);
  if (!/\s/.test(chars[EXCERPT_MAX - 1])) {
    const space = cut.findLastIndex((c) => /\s/.test(c));
    if (space > 0) cut = cut.slice(0, space);
  }
  return `${cut.join("").trimEnd()}…`;
}

module.exports = {
  noteExcerpt,
  formatTitle,
  createDatePath,
  formatTags,
  isUsableTag,
  timeSlug,
  noteSlug,
};
