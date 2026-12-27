// What another app shared to Homepost (the Web Share Target in public/site.webmanifest), as the
// body of a new note. Parameters come from the query string, so each may be missing, an array or
// an object: only strings count, and each is capped before anything else is done with it.
const SHARE_MAX = 10_000;

const param = (query, name) => {
  const value = query?.[name];
  return typeof value === "string" ? value.slice(0, SHARE_MAX).trim() : "";
};

// The shared text, then the shared URL on its own line unless the text already has it. With
// neither, the shared title. Capped at SHARE_MAX; "" when nothing was shared.
function sharedNote(query) {
  const text = param(query, "text");
  const url = param(query, "url");
  let note;
  if (!text && !url) note = param(query, "title");
  else if (!url || text.includes(url)) note = text;
  else note = text ? `${text}\n${url}` : url;
  return note.slice(0, SHARE_MAX);
}

module.exports = { SHARE_MAX, sharedNote };
