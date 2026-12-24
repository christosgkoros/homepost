-- Adds Zola to the site generators (see util/publishing.js GENERATORS).

ALTER TABLE settings
  DROP CONSTRAINT settings_generator_check,
  ADD CONSTRAINT settings_generator_check
    CHECK (generator IN ('hugo', 'jekyll', 'eleventy', 'hexo', 'zola', 'other'));
