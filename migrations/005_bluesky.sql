-- Bluesky over atproto OAuth (see util/bluesky/client.js and db/bluesky.js).
-- Both tables hold values sealed by util/secrets.js (AES-256-GCM under the user's data key, with
-- the user id and a field name as additional authenticated data), because they contain DPoP
-- private keys, PKCE verifiers and tokens. Nothing here is readable from a database dump alone.

-- Pending authorizations, between /authorize and the callback. Only valid for 10 minutes.
CREATE TABLE bluesky_oauth_states (
  key text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  iv bytea NOT NULL,
  ciphertext bytea NOT NULL,
  tag bytea NOT NULL,
  key_version integer NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);

CREATE INDEX bluesky_oauth_states_expires_at ON bluesky_oauth_states (expires_at);

-- Each user's connected account and its OAuth session (DPoP key and token set)
CREATE TABLE bluesky_connections (
  user_id bigint PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  did text NOT NULL,
  handle text,
  pds_url text NOT NULL,
  issuer text NOT NULL,
  session_iv bytea NOT NULL,
  session_ciphertext bytea NOT NULL,
  session_tag bytea NOT NULL,
  session_key_version integer NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
