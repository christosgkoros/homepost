const express = require("express");
const createError = require("http-errors");
const { MAX_IMAGES, MAX_IMAGE_BYTES } = require("./images");

// Text fields and the multipart framing around the photos
const MAX_FIELDS = 50;
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_BODY_BYTES = MAX_IMAGES * MAX_IMAGE_BYTES + MAX_TEXT_BYTES;

// The whole body in memory, capped, never inflated (the cap is on the bytes as sent)
const rawBody = express.raw({
  type: "multipart/form-data",
  limit: MAX_BODY_BYTES,
  inflate: false,
});

const tooLarge = () =>
  createError(413, `Photos must be ${MAX_IMAGE_BYTES / 1024 / 1024} MB or smaller each.`);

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
// no token and is refused.
function multipartForm(req, res, next) {
  if (!req.is("multipart/form-data") || !req.isAuthenticated?.()) return next();
  rawBody(req, res, async (err) => {
    if (err) return next(err.type === "entity.too.large" ? tooLarge() : err);
    try {
      const { body, files } = await parseMultipart(req.body, req.get("content-type"));
      req.body = body;
      req.files = files;
      next();
    } catch (error) {
      next(error);
    }
  });
}

module.exports = { multipartForm, parseMultipart, MAX_FIELDS, MAX_BODY_BYTES };
