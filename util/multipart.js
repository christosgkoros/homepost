const express = require("express");
const createError = require("http-errors");
const { MAX_IMAGES, MAX_IMAGE_BYTES } = require("./images");
const { limiters } = require("./rateLimit");

const MB = 1024 * 1024;
const MAX_FIELDS = 50;
// The whole request, photos, text fields and framing together. Cloud Run refuses HTTP/1 request
// bodies over 32 MiB with its own error page, so the app's cap stays under that and says so:
// four photos of 10 MB each don't fit in one note.
const MAX_BODY_BYTES = 30 * MB;
// What all uploads being read at once may hold in memory on one instance. Each body is held
// about twice while it is parsed (the raw bytes and the parsed parts), so this allows two
// full-size uploads at a time; a request past it waits for none and gets a 503.
const MAX_BUFFERED_BYTES = 2 * MAX_BODY_BYTES;

const tooLarge = () =>
  createError(
    413,
    `Photos must be ${MAX_IMAGE_BYTES / MB} MB or smaller each, and ${MAX_BODY_BYTES / MB} MB together.`,
  );

// A multipart body (Buffer) as { body, files }: body like express.urlencoded's (a repeated name
// becomes an array), files [{ field, buffer }] for the non-empty file parts. Parsed by the
// platform's FormData. Throws an http-errors error past a limit or on a malformed body.
async function parseMultipart(buffer, contentType) {
  let form;
  try {
    form = await new Response(buffer, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw createError(400, "The form couldn't be read. Reload the page and try again.");
  }
  const body = Object.create(null);
  const files = [];
  let entries = 0;
  for (const [name, value] of form) {
    if (++entries > MAX_FIELDS + MAX_IMAGES)
      throw createError(413, "The form has too many fields.");
    if (typeof value === "string") {
      body[name] = name in body ? [].concat(body[name], value) : value;
    } else if (value.size > 0) {
      // An input with no file chosen sends an empty part, which isn't a photo
      if (files.length >= MAX_IMAGES)
        throw createError(413, `Attach at most ${MAX_IMAGES} photos.`);
      if (value.size > MAX_IMAGE_BYTES) throw tooLarge();
      files.push({ field: name, buffer: Buffer.from(await value.arrayBuffer()) });
    }
  }
  return { body, files };
}

// For the composer's form: parses a signed-in user's multipart POST into req.body and req.files
// before the CSRF check reads req.body._csrf. A signed-out request isn't read at all, so it has
// no token and is refused. Before any byte of the body is read, the user's upload rate limit is
// counted and the body's declared size is reserved against the instance's memory budget, so
// nobody can make the app buffer more than maxBufferedBytes at once.
function createMultipartForm({
  limiter = limiters.uploads,
  maxBodyBytes = MAX_BODY_BYTES,
  maxBufferedBytes = MAX_BUFFERED_BYTES,
} = {}) {
  const rawBody = express.raw({ type: "multipart/form-data", limit: maxBodyBytes, inflate: false });
  let buffered = 0;

  return function multipartForm(req, res, next) {
    if (!req.is("multipart/form-data") || !req.isAuthenticated?.()) return next();
    // A refusal below answers before the body is read: drain it then, without keeping it, so the
    // browser gets the answer instead of a reset connection
    res.once("finish", () => {
      if (!req.readableEnded) req.resume();
    });
    limiter(req, res, () => {
      // Browsers send the length of a form; without one, assume the largest body allowed. A body
      // declared over the cap is refused by express.raw from its length alone, unread.
      const declared = Number(req.get("content-length"));
      const known = Number.isFinite(declared) && declared >= 0;
      const reserved = known && declared > maxBodyBytes ? 0 : known ? declared : maxBodyBytes;
      if (buffered + reserved > maxBufferedBytes) {
        res.set("Retry-After", "10");
        return next(createError(503, "Busy with other uploads. Try again in a few seconds."));
      }
      buffered += reserved;
      let released = false;
      const release = () => {
        if (!released) buffered -= reserved;
        released = true;
      };
      res.on("close", release);
      rawBody(req, res, async (err) => {
        if (err) {
          release();
          return next(err.type === "entity.too.large" ? tooLarge() : err);
        }
        try {
          const { body, files } = await parseMultipart(req.body, req.get("content-type"));
          req.body = body;
          req.files = files;
          next();
        } catch (error) {
          release();
          next(error);
        }
      });
    });
  };
}

const multipartForm = createMultipartForm();

module.exports = {
  multipartForm,
  createMultipartForm,
  parseMultipart,
  MAX_FIELDS,
  MAX_BODY_BYTES,
  MAX_BUFFERED_BYTES,
};
