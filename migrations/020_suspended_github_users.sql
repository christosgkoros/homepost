-- GitHub accounts the operator has suspended: they can't sign in, and an existing session ends on
-- its next request (db/users.js). Keyed on the GitHub user id with no foreign key to users, so a
-- suspension outlives the users row and deleting the account doesn't lift it. Rows are added and
-- removed by the operator with SQL only; nothing in the app writes here.

CREATE TABLE suspended_github_users (
  github_user_id bigint PRIMARY KEY,
  github_login text NOT NULL,
  reason text,
  suspended_at timestamptz NOT NULL DEFAULT now()
);
