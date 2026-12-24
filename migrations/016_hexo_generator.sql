-- Adds Hexo to the site generators (see util/publishing.js GENERATORS), and whether setup found
-- that the Hexo site is deployed from a computer with hexo deploy (a top-level deploy: mapping
-- with type: git in _config.yml), so /settings can say a commit alone won't update it.
-- NULL means false.

ALTER TABLE settings
  DROP CONSTRAINT settings_generator_check,
  ADD CONSTRAINT settings_generator_check
    CHECK (generator IN ('hugo', 'jekyll', 'eleventy', 'hexo', 'other'));

ALTER TABLE settings ADD COLUMN hexo_deploys boolean;
