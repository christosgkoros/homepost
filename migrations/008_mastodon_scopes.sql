-- Mastodon apps and connections remember the OAuth scopes they were made with (see
-- util/mastodon.js scopesFor). Instances that support the profile scope (Mastodon 4.3+) are asked
-- for "write:statuses profile", so the app can read which account was connected; older ones get
-- "write:statuses" only. An app's scopes are fixed when it is registered, so each set of scopes
-- gets its own app on an instance. Existing rows were made with write:statuses only.

ALTER TABLE mastodon_apps ADD COLUMN scopes text NOT NULL DEFAULT 'write:statuses';
ALTER TABLE mastodon_apps DROP CONSTRAINT mastodon_apps_instance_redirect_uri_key;
ALTER TABLE mastodon_apps ADD CONSTRAINT mastodon_apps_instance_redirect_uri_scopes_key
  UNIQUE (instance, redirect_uri, scopes);

ALTER TABLE mastodon_connections ADD COLUMN scopes text NOT NULL DEFAULT 'write:statuses';
