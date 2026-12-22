-- Users who signed in with GitHub, their publishing settings, and the session table for connect-pg-simple

CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  github_user_id bigint NOT NULL UNIQUE,
  github_login text NOT NULL,
  name text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  user_id bigint PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  repo_id bigint,
  repo_full_name text,
  installation_id bigint,
  content_dir text NOT NULL DEFAULT 'content/notes',
  front_matter text NOT NULL DEFAULT 'toml' CHECK (front_matter IN ('toml', 'yaml')),
  url_template text,
  branch text,
  draft boolean NOT NULL DEFAULT false
);

-- The schema connect-pg-simple expects (its table.sql)
CREATE TABLE session (
  sid varchar NOT NULL PRIMARY KEY,
  sess json NOT NULL,
  expire timestamp(6) NOT NULL
);

CREATE INDEX "IDX_session_expire" ON session (expire);
