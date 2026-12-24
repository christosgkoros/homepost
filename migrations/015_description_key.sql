-- The front matter key for a description taken from the note's first sentence
-- (util/publishing.js DESCRIPTION_KEYS). NULL means no description line, so existing notes come
-- out unchanged.

ALTER TABLE settings ADD COLUMN description_key text
  CHECK (description_key IN ('description', 'summary', 'excerpt'));
