-- Mastodon over OAuth, per instance (see util/mastodon.js and db/mastodon.js).
-- mastodon_apps holds the service's own app on each instance. Its client_secret is stored in
-- plaintext by decision: it belongs to the service, not a user, and grants no account access alone.
-- mastodon_connections says which instance and account each user connected. The user's access
-- token itself lives in secrets (field mastodon_token), envelope-encrypted.

CREATE TABLE mastodon_apps (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instance text NOT NULL,
  redirect_uri text NOT NULL,
  client_id text NOT NULL,
  client_secret text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance, redirect_uri)
);

CREATE TABLE mastodon_connections (
  user_id bigint PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  instance text NOT NULL,
  account_handle text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
);
