# Operations

What the operator of a hosted Homepost does by hand, with SQL, because the app has no screen for it: see who uses it, suspend someone, end someone's sessions, and delete someone's data when they ask by email. Run the queries in your database's SQL editor (such as Neon's) or in `psql`.

`db/operations.test.js` runs every `sql` block below against a migrated test database, so a schema change that breaks one fails CI. Change the queries and the test together.

## Before running anything

- **Placeholders.** `:'login'` is a GitHub login, `:'reason'` a short note to yourself, `:github_user_id` a GitHub user id. In `psql`, set them first (`\set login octocat`, `\set reason 'Spam'`, `\set github_user_id 583231`); in a SQL editor, replace them by hand (`:'login'` becomes `'octocat'`). Logins are matched without regard to case, as on GitHub.
- **Look first.** Run the `SELECT` that shows the rows a change affects, and check it is the person you mean (the GitHub id, not only the login: logins can be renamed and reused).
- **Wrap writes in a transaction.** Every write below is between `BEGIN` and `COMMIT`. In `psql`, you can run it up to the `COMMIT`, check the row counts it prints (`DELETE 1`), and type `ROLLBACK` instead if they are wrong.
- **Note the time** before a write. If something goes wrong anyway, Neon's point-in-time restore (Backup & Restore in the Neon console) can bring the database back to a moment before it, within the history your plan keeps. Restore to a new branch first and copy back what you need, rather than rolling the whole database back over other people's changes.
- **Never select secret columns.** The queries here leave out `secrets`, `user_keys`, `bluesky_oauth_states` and the `session_*` columns of `bluesky_connections`, and `mastodon_apps.client_secret`. They are encrypted or service credentials, and have no business in an SQL editor's history.

## Who uses it

How many people have signed in, and how many signed up lately:

```sql
SELECT
  count(*) AS users,
  count(*) FILTER (WHERE created_at > now() - interval '7 days') AS last_7_days,
  count(*) FILTER (WHERE created_at > now() - interval '30 days') AS last_30_days
FROM users;
```

One person by GitHub login: their ids, when they signed up, whether a repo is set up, which networks are connected, when they last used it, and whether they are suspended. `last_used_at` is the latest of their last commit, Mastodon post and AI suggestion (Bluesky posts aren't recorded).

```sql
SELECT
  u.id,
  u.github_user_id,
  u.github_login,
  u.created_at,
  s.repo_full_name,
  s.installation_id IS NOT NULL AS repo_set_up,
  m.instance AS mastodon_instance,
  m.account_handle AS mastodon_account,
  b.handle AS bluesky_handle,
  EXISTS (
    SELECT 1 FROM secrets k WHERE k.user_id = u.id AND k.field = 'openrouter_key'
  ) AS openrouter_connected,
  GREATEST(
    s.repo_last_used_at,
    m.last_used_at,
    (SELECT max(k.last_used_at) FROM secrets k WHERE k.user_id = u.id)
  ) AS last_used_at,
  EXISTS (
    SELECT 1 FROM suspended_github_users x WHERE x.github_user_id = u.github_user_id
  ) AS suspended
FROM users u
LEFT JOIN settings s ON s.user_id = u.id
LEFT JOIN mastodon_connections m ON m.user_id = u.id
LEFT JOIN bluesky_connections b ON b.user_id = u.id
WHERE lower(u.github_login) = lower(:'login');
```

## Suspend and unsuspend

A suspended GitHub account can't sign in, and an existing session ends on its next request, so suspending needs no session cleanup. Suspensions are keyed on the GitHub user id and outlive the user's data. The app never writes to `suspended_github_users`; only you do.

Suspend someone who has signed in, taking the GitHub id from `users` (look them up first, above). It suspends no one if the login isn't found, and leaves an existing suspension as it is:

```sql
BEGIN;
INSERT INTO suspended_github_users (github_user_id, github_login, reason)
SELECT github_user_id, github_login, :'reason'
FROM users
WHERE lower(github_login) = lower(:'login')
ON CONFLICT (github_user_id) DO NOTHING;
COMMIT;
```

Suspend someone who hasn't signed in yet, by GitHub id (`https://api.github.com/users/<login>` shows it as `id`):

```sql
BEGIN;
INSERT INTO suspended_github_users (github_user_id, github_login, reason)
VALUES (:github_user_id, :'login', :'reason')
ON CONFLICT (github_user_id) DO NOTHING;
COMMIT;
```

List suspensions, newest first:

```sql
SELECT github_user_id, github_login, reason, suspended_at
FROM suspended_github_users
ORDER BY suspended_at DESC;
```

Lift a suspension. Check the row first:

```sql
SELECT github_user_id, github_login, reason, suspended_at
FROM suspended_github_users
WHERE lower(github_login) = lower(:'login');
```

```sql
BEGIN;
DELETE FROM suspended_github_users WHERE lower(github_login) = lower(:'login');
COMMIT;
```

## End someone's sessions

Signs them out everywhere without suspending them; they can sign in again. Sessions aren't linked to `users` by a key: Passport keeps the user id in `sess.passport.user`, and this matches on it as `db/account.js` does. Check how many sessions they have:

```sql
SELECT count(*) AS sessions
FROM session
WHERE sess->'passport'->>'user' = (
  SELECT id::text FROM users WHERE lower(github_login) = lower(:'login')
);
```

```sql
BEGIN;
DELETE FROM session
WHERE sess->'passport'->>'user' = (
  SELECT id::text FROM users WHERE lower(github_login) = lower(:'login')
);
COMMIT;
```

## Delete someone's data on request

When someone asks by email instead of using "Delete account" on `/account`. These are the two deletes `db/account.js` `deleteUser` runs, in one transaction: their sessions, then the `users` row, which removes their settings, secrets, data keys and Mastodon and Bluesky connections with it (`ON DELETE CASCADE`). Look them up first (above), and keep the `id` and `github_user_id` in your reply to them.

```sql
BEGIN;
DELETE FROM session
WHERE sess->'passport'->>'user' = (
  SELECT id::text FROM users WHERE lower(github_login) = lower(:'login')
);
DELETE FROM users WHERE lower(github_login) = lower(:'login');
COMMIT;
```

Then tell them:

- **Their Mastodon and Bluesky tokens are still valid at the instance.** "Delete account" in the app revokes them first; this doesn't. Ask them to revoke Homepost under their Mastodon instance's authorized apps (Preferences, Account, Authorized apps) and in Bluesky's settings.
- **Their OpenRouter key** is deleted here, but neither the app nor this revokes it at OpenRouter; they can delete it in their OpenRouter account's API keys.
- **Uninstall the GitHub App** from their account or repo in GitHub (Settings, Applications), so it no longer has access to the repo.
- Notes already committed to their repo, and posts already on Mastodon or Bluesky, are theirs and stay where they are.

If they are suspended, the suspension stays (it has no foreign key to `users`), so they still can't sign in again. Lift it only if you mean to.

## Search engines

In production with `PUBLIC_URL` set, a `GET` or `HEAD` on any other host the service answers on (`www.homepost.site`, or the `*.run.app` URL) gets a 301 to the same path and query on `PUBLIC_URL`, so search engines see one copy of the site. Other methods (webhooks, form posts) and `GET /health` are never redirected. The public pages also have a `<link rel="canonical">` on `PUBLIC_URL`.

`/robots.txt` keeps crawlers out of the signed-in and flow paths, and names the sitemap. Submit `<PUBLIC_URL>/sitemap.xml` (`https://homepost.site/sitemap.xml`) in Google Search Console; it lists `/`, `/privacy` and `/terms`, and is a 404 without `PUBLIC_URL`.
