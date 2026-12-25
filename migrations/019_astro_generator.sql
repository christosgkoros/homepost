-- Adds Astro to the site generators (see util/publishing.js GENERATORS), and the content schema's
-- image key, such as heroImage, which an Astro page bundle's first photo goes into
-- (util/postCheck.js schemaSettings). NULL means none.

ALTER TABLE settings
  DROP CONSTRAINT settings_generator_check,
  ADD CONSTRAINT settings_generator_check
    CHECK (generator IN ('hugo', 'jekyll', 'eleventy', 'hexo', 'zola', 'astro', 'other'));

ALTER TABLE settings ADD COLUMN image_key text
  CHECK (image_key ~ '^[A-Za-z_][A-Za-z0-9_-]*$');
