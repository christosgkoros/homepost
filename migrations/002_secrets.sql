-- Per-user secrets (Mastodon token, AI key) under envelope encryption, see util/secrets.js.
-- user_keys holds each user's data key, wrapped by Cloud KMS (or the local wrapper in development).
-- secrets holds AES-256-GCM ciphertext; key_version says which of the user's data keys sealed it.

CREATE TABLE user_keys (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key_version integer NOT NULL CHECK (key_version > 0),
  wrapped_key bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key_version)
);

CREATE TABLE secrets (
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  field text NOT NULL,
  iv bytea NOT NULL CHECK (octet_length(iv) = 12),
  ciphertext bytea NOT NULL,
  tag bytea NOT NULL CHECK (octet_length(tag) = 16),
  key_version integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, field),
  FOREIGN KEY (user_id, key_version) REFERENCES user_keys (user_id, key_version)
);
