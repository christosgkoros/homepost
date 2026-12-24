-- Whether an Eleventy site leaves out pages with draft: true, as eleventy-base-blog's drafts
-- preprocessor does (Eleventy itself has no drafts). Only then does Homepost offer drafts on an
-- Eleventy site (see util/publishing.js supportsDrafts). NULL means false.

ALTER TABLE settings ADD COLUMN site_skips_drafts boolean;
