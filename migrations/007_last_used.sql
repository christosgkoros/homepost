-- When each connection was last used, for the /account page (see routes/account.js). NULL means
-- not used since it was connected. Updated best effort: a failed update never fails the action.
-- settings.repo_last_used_at: the last note committed to the blog repo
-- mastodon_connections.last_used_at: the last note posted to Mastodon
-- secrets.last_used_at: the last suggestion made with that secret (the openrouter_key field), so
-- it goes with the key when the key is deleted

ALTER TABLE settings
  ADD COLUMN repo_last_used_at timestamptz;

ALTER TABLE mastodon_connections
  ADD COLUMN last_used_at timestamptz;

ALTER TABLE secrets
  ADD COLUMN last_used_at timestamptz;
