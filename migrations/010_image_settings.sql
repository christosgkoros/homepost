-- Where photos go in the repo when the note isn't a page bundle, and the path notes link them
-- with (see util/images.js imageLocation). NULL means Hugo's static/images and /images, so
-- existing users see no change.

ALTER TABLE settings
  ADD COLUMN image_dir text,
  ADD COLUMN image_url text;
