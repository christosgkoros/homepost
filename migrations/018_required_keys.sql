-- The front matter keys a publish must write, saved by "Check against my posts" and at the end of
-- the setup content step (util/postCheck.js requiredKeys): { "source": "schema" | "posts",
-- "keys": [{ "key": ..., "type": ... }] }. NULL means none known, so publishing goes on as before.

ALTER TABLE settings ADD COLUMN required_keys jsonb;
