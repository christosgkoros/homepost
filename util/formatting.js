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
// or from the time alone when those words give no slug (a note that is only emoji, say).
function noteSlug(title, note, date) {
  if (title && title.trim()) return formatTitle(title);
  const words = (note || "").trim().split(/\s+/).slice(0, SLUG_WORDS).join(" ");
  const slug = formatTitle(words);
  return slug ? `${slug}-${timeSlug(date)}` : timeSlug(date);
}

module.exports = {
  formatTitle,
  applyLeadingZero,
  createDatePath,
  formatTags,
  isUsableTag,
  timeSlug,
  noteSlug,
};
