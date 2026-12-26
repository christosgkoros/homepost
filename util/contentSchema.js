// Reads an Astro site's content collection schema (src/content.config.ts) as text, for "Check
// against my posts" on /settings. The file is never evaluated, imported or transpiled: a small
// scanner turns it into tokens, skipping strings, template literals, regular expressions and
// comments, and only a few plain shapes are understood. Anything else gives null, and the check
// falls back to the site's existing posts.

const MAX_SCHEMA_BYTES = 64 * 1024;
// How deeply brackets and template literals may nest. Real configs stay far below it; past it the
// file gives null, so deeply nested input can't exhaust the stack.
const MAX_DEPTH = 64;
const SCHEMA_PATHS = [
  "src/content.config.ts",
  "src/content.config.mts",
  "src/content.config.js",
  "src/content.config.mjs",
  "src/content/config.ts",
  "src/content/config.js",
];

const OPEN = { "(": ")", "[": "]", "{": "}" };
const CLOSE = new Set([")", "]", "}"]);
const IDENT = /[A-Za-z0-9_$]/;
// After one of these a / starts a division, anywhere else a regular expression
const ENDS_VALUE = new Set([")", "]"]);

// The end of a '…' or "…" string starting at i (the index after its closing quote), or -1
function skipQuoted(source, i) {
  const quote = source[i];
  for (let j = i + 1; j < source.length; j++) {
    if (source[j] === "\\") j++;
    else if (source[j] === quote) return j + 1;
    else if (source[j] === "\n") return -1;
  }
  return -1;
}

// The end of a `…` template starting at i, or -1. ${…} parts are skipped with their own strings,
// templates and comments; dynamic says whether there were any. depth counts the templates this
// one sits in, and nesting past MAX_DEPTH gives -1.
function skipTemplate(source, i, depth = 0) {
  if (depth >= MAX_DEPTH) return { end: -1 };
  let dynamic = false;
  for (let j = i + 1; j < source.length; j++) {
    if (source[j] === "\\") j++;
    else if (source[j] === "`") return { end: j + 1, dynamic };
    else if (source[j] === "$" && source[j + 1] === "{") {
      dynamic = true;
      let braces = 1;
      j += 2;
      while (j < source.length && braces) {
        const c = source[j];
        if (c === "'" || c === '"') j = skipQuoted(source, j);
        else if (c === "`") j = skipTemplate(source, j, depth + 1).end;
        else if (c === "/" && source[j + 1] === "*") {
          const close = source.indexOf("*/", j + 2);
          j = close === -1 ? -1 : close + 2;
        } else {
          if (c === "{") braces++;
          if (c === "}") braces--;
          j++;
        }
        if (j < 1) return { end: -1 };
      }
      j--;
    }
  }
  return { end: -1 };
}

// The end of a /…/flags regular expression starting at i, or -1
function skipRegex(source, i) {
  let inClass = false;
  for (let j = i + 1; j < source.length; j++) {
    const c = source[j];
    if (c === "\\") j++;
    else if (c === "\n") return -1;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      j++;
      while (j < source.length && IDENT.test(source[j])) j++;
      return j;
    }
  }
  return -1;
}

// The source as tokens: { t: "id" | "str" | "num" | "re" | "p", v }, a str's v being null for a
// template with ${…}. Each bracket token gets m, the index of its partner. null when a string or
// comment doesn't end, the brackets don't pair up or they nest deeper than MAX_DEPTH.
/** @typedef {{ t: string, v?: string | null, m?: number }} Token */

/**
 * @param {string} source
 * @returns {Token[] | null}
 */
function tokenize(source) {
  /** @type {Token[]} */
  const tokens = [];
  const open = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const last = tokens[tokens.length - 1];
    if (/\s/.test(c)) {
      i++;
    } else if (c === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
    } else if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) return null;
      i = end + 2;
    } else if (c === "'" || c === '"') {
      const end = skipQuoted(source, i);
      if (end === -1) return null;
      tokens.push({ t: "str", v: source.slice(i + 1, end - 1).replace(/\\(.)/g, "$1") });
      i = end;
    } else if (c === "`") {
      const { end, dynamic } = skipTemplate(source, i);
      if (end === -1) return null;
      tokens.push({ t: "str", v: dynamic ? null : source.slice(i + 1, end - 1) });
      i = end;
    } else if (
      c === "/" &&
      !(last && (last.t === "id" || last.t === "num" || last.t === "str" || ENDS_VALUE.has(last.v)))
    ) {
      const end = skipRegex(source, i);
      if (end === -1) return null;
      tokens.push({ t: "re" });
      i = end;
    } else if (IDENT.test(c)) {
      let j = i;
      while (j < source.length && IDENT.test(source[j])) j++;
      tokens.push({ t: /[0-9]/.test(c) ? "num" : "id", v: source.slice(i, j) });
      i = j;
    } else {
      const v = source.startsWith("...", i) ? "..." : source.startsWith("=>", i) ? "=>" : c;
      const token = { t: "p", v };
      if (OPEN[v]) {
        if (open.length >= MAX_DEPTH) return null;
        open.push(tokens.length);
      }
      if (CLOSE.has(v)) {
        const k = open.pop();
        if (k === undefined || OPEN[tokens[k].v] !== v) return null;
        tokens[k].m = tokens.length;
        token.m = k;
      }
      tokens.push(token);
      i += v.length;
    }
  }
  return open.length ? null : tokens;
}

const is = (token, v) => token?.t === "p" && token.v === v;

// [start, end) ranges of tokens split at the commas between start and end at the top level
function splitTop(tokens, start, end) {
  const parts = [];
  let from = start;
  for (let k = start; k < end; k++) {
    if (OPEN[tokens[k].v] && tokens[k].t === "p") k = tokens[k].m;
    else if (is(tokens[k], ",")) {
      parts.push([from, k]);
      from = k + 1;
    }
  }
  if (from < end) parts.push([from, end]);
  return parts;
}

// The properties of the { … } object literal whose { is at open, as a Map of key to [start, end)
// value range. shorthand allows { blog } (its value is the key's own token); a spread, computed
// key or method gives null.
function readObject(tokens, open, { shorthand = false } = {}) {
  if (!is(tokens[open], "{")) return null;
  const props = new Map();
  for (const [s, e] of splitTop(tokens, open + 1, tokens[open].m)) {
    const key = tokens[s];
    if (key.t !== "id" && key.t !== "str") return null;
    if (key.v === null) return null;
    if (e === s + 1 && shorthand && key.t === "id") props.set(key.v, [s, e]);
    else if (is(tokens[s + 1], ":") && e > s + 2) props.set(key.v, [s + 2, e]);
    else return null;
  }
  return props;
}

// A call chain filling [start, end) exactly: a dotted path, its arguments, then any .method(…)
// calls, as { path, args: [start, end), calls: [{ name, args }] }. Anything else gives null.
function readChain(tokens, start, end) {
  const path = [];
  let k = start;
  while (tokens[k]?.t === "id") {
    path.push(tokens[k].v);
    k++;
    if (!is(tokens[k], ".")) break;
    k++;
  }
  if (!path.length || !is(tokens[k], "(")) return null;
  const args = [k + 1, tokens[k].m];
  k = tokens[k].m + 1;
  const calls = [];
  while (k < end) {
    if (!is(tokens[k], ".") || tokens[k + 1]?.t !== "id" || !is(tokens[k + 2], "(")) return null;
    calls.push({ name: tokens[k + 1].v, args: [k + 3, tokens[k + 2].m] });
    k = tokens[k + 2].m + 1;
  }
  return k === end ? { path: path.join("."), args, calls } : null;
}

const BASE_TYPES = {
  "z.string": "string",
  "z.coerce.string": "string",
  "z.date": "date",
  "z.coerce.date": "date",
  "z.boolean": "boolean",
  "z.coerce.boolean": "boolean",
  "z.number": "number",
  "z.coerce.number": "number",
  image: "image",
};
const OPTIONAL = new Set(["optional", "nullish", "default", "catch"]);
const UNSAFE = new Set(["extend", "merge", "and", "or", "pipe", "omit", "pick", "partial"]);

// One key's schema as { required, type, values? }, or null when it can't be read safely
function readField(tokens, start, end) {
  const chain = readChain(tokens, start, end);
  if (!chain) return null;
  const [first] = splitTop(tokens, ...chain.args);
  let field;
  if (chain.path === "z.optional" || chain.path === "z.nullable") {
    const inner = first && readField(tokens, ...first);
    if (!inner) return null;
    field = { ...inner, required: chain.path === "z.nullable" && inner.required };
  } else if (BASE_TYPES[chain.path]) {
    field = { required: true, type: BASE_TYPES[chain.path] };
  } else if (chain.path === "z.array") {
    const inner = first && readField(tokens, ...first);
    if (!inner) return null;
    field = { required: true, type: inner.type === "string" ? "stringList" : "unknown" };
  } else if (chain.path === "z.enum") {
    const list = first && tokens[first[0]];
    const items =
      is(list, "[") && list.m === first[1] - 1 ? splitTop(tokens, first[0] + 1, list.m) : [];
    const values = items.map(([s, e]) =>
      e === s + 1 && tokens[s].t === "str" ? tokens[s].v : null,
    );
    field =
      values.length && values.every((v) => typeof v === "string")
        ? { required: true, type: "enum", values }
        : { required: true, type: "unknown" };
  } else if (chain.path.startsWith("z.") && chain.path !== "z.lazy") {
    field = { required: true, type: "unknown" };
  } else {
    return null; // reference(), a variable or a helper of the site's own
  }
  for (const { name } of chain.calls) {
    if (UNSAFE.has(name)) return null;
    if (OPTIONAL.has(name)) field = { ...field, required: false };
    if (name === "array") {
      field = { required: true, type: field.type === "string" ? "stringList" : "unknown" };
    }
  }
  return field;
}

const SAFE_OBJECT_CALLS = new Set(["strict", "strip", "passthrough", "describe"]);

// The keys of a collection's schema: z.object({ … }), or ({ image }) => z.object({ … })
function readSchema(tokens, start, end) {
  if (is(tokens[start], "(") && is(tokens[tokens[start].m + 1], "=>")) {
    start = tokens[start].m + 2;
  } else if (tokens[start]?.t === "id" && is(tokens[start + 1], "=>")) {
    start += 2;
  }
  const chain = readChain(tokens, start, end);
  if (chain?.path !== "z.object") return null;
  if (!chain.calls.every(({ name }) => SAFE_OBJECT_CALLS.has(name))) return null;
  const props = readObject(tokens, chain.args[0]);
  if (!props || chain.args[1] !== tokens[chain.args[0]].m + 1) return null;
  const keys = [];
  for (const [key, range] of props) {
    const field = readField(tokens, ...range);
    if (!field) return null;
    keys.push({ key, ...field });
  }
  return keys;
}

// A folder path without ./ in front or / at the end
const folder = (path) =>
  String(path || "")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");

// The collections in the file: [{ name, base, schema: [start, end) or null }]. A collection's
// name is its key in export const collections = { … }, or else its variable's name.
function findCollections(tokens) {
  const names = new Map(); // variable name to collection name
  for (let k = 0; k + 2 < tokens.length; k++) {
    if (tokens[k].v === "collections" && is(tokens[k + 1], "=") && is(tokens[k + 2], "{")) {
      for (const [name, [s, e]] of readObject(tokens, k + 2, { shorthand: true }) || []) {
        if (e === s + 1 && tokens[s].t === "id") names.set(tokens[s].v, name);
      }
    }
  }
  const collections = [];
  for (let k = 2; k + 1 < tokens.length; k++) {
    if (tokens[k].v !== "defineCollection" || !is(tokens[k + 1], "(")) continue;
    const binding = tokens[k - 2];
    let name = null;
    if (is(tokens[k - 1], ":")) name = binding.v;
    else if (is(tokens[k - 1], "=") && binding.t === "id") name = names.get(binding.v) || binding.v;
    const props = readObject(tokens, k + 2);
    if (!name || !props) continue;
    let base = null;
    const loader = props.get("loader");
    for (let j = loader?.[0]; loader && j < loader[1]; j++) {
      if (tokens[j].v === "glob" && is(tokens[j + 1], "(")) {
        const range = readObject(tokens, j + 2)?.get("base");
        if (range && range[1] === range[0] + 1 && tokens[range[0]].t === "str") {
          base = tokens[range[0]].v;
        }
      }
    }
    collections.push({ name, base, schema: props.get("schema") || null });
  }
  return collections;
}

// The schema of the collection for contentDir in a content config file's source, as { collection,
// keys: [{ key, required, type, values? }] } (type string, date, boolean, number, stringList,
// image, enum with its values, or unknown), or null when there's none or it can't be read safely.
// The collection is the one whose glob({ base }) names the folder, or else the one named after
// the folder's last segment.
function readContentSchema(source, contentDir) {
  if (typeof source !== "string" || !source.trim()) return null;
  if (Buffer.byteLength(source, "utf8") > MAX_SCHEMA_BYTES) return null;
  const tokens = tokenize(source);
  if (!tokens) return null;
  const dir = folder(contentDir);
  const collections = findCollections(tokens);
  const found =
    collections.find(({ base }) => base !== null && folder(base) === dir) ||
    collections.find(({ name }) => name === dir.split("/").pop());
  if (!found?.schema) return null;
  const keys = readSchema(tokens, ...found.schema);
  return keys ? { collection: found.name, keys } : null;
}

// The first content config file on the reader's branch (a util/githubApp.js repoReader) and its
// schema for contentDir: { path, schema } with schema null when it can't be read, or null when
// the site has no such file. A missing file is a 404, which only moves on to the next name.
async function loadContentSchema(reader, contentDir) {
  for (const path of SCHEMA_PATHS) {
    let source;
    try {
      source = await reader.readFile(path);
    } catch (err) {
      if (err.status === 404) continue;
      throw err;
    }
    if (typeof source === "string") return { path, schema: readContentSchema(source, contentDir) };
  }
  return null;
}

module.exports = { readContentSchema, loadContentSchema, SCHEMA_PATHS };
