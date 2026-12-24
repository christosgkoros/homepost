-- The front matter key names for a note's date and tags (util/publishing.js DATE_KEYS and
-- TAGS_KEYS), such as Astro's pubDate, or none for tags. NULL means the generator's default,
-- date and tags, so existing notes come out unchanged.

ALTER TABLE settings ADD COLUMN date_key text;
ALTER TABLE settings ADD COLUMN tags_key text;
