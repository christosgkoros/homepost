-- How note files are named inside the content folder (see util/publishing.js notePath). NULL
-- means the original layout, {yyyy}/{mm}/{dd}/{slug}.md, so existing users see no change.

ALTER TABLE settings
  ADD COLUMN path_template text;
