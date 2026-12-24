-- Fixed front matter keys written into every note after Homepost's own, such as Jekyll's
-- layout: post. An array of { key, value } in the saved order (see util/publishing.js
-- parseFrontMatterFields). NULL means none, so existing notes are written as before.

ALTER TABLE settings
  ADD COLUMN extra_front_matter jsonb;
