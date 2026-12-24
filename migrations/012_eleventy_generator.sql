-- Adds Eleventy (Build Awesome) to the site generators (see util/publishing.js GENERATORS).
-- 009_generator.sql declared the CHECK on the column without a name, so Postgres named it
-- settings_generator_check.

ALTER TABLE settings
  DROP CONSTRAINT settings_generator_check,
  ADD CONSTRAINT settings_generator_check
    CHECK (generator IN ('hugo', 'jekyll', 'eleventy', 'other'));
