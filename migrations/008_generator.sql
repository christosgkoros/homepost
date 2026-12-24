-- Which static site generator the blog repo uses (see util/publishing.js GENERATORS). NULL means
-- hugo, so existing users see no change. Only Hugo notes can be drafts for now: Jekyll and other
-- Markdown sites ignore draft = true and would publish the note.

ALTER TABLE settings
  ADD COLUMN generator text CHECK (generator IN ('hugo', 'jekyll', 'other'));
