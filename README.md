# Homepost

Post from your phone to your own [Hugo](https://gohugo.io/) or [Jekyll](https://jekyllrb.com/) site, then to Mastodon. Write a short note, let AI suggest a title and tags, commit it to your blog's GitHub repository and share it on Mastodon.

You sign in with GitHub (through a GitHub App), type a note in the composer and either ask for suggestions or publish. Publishing writes a Markdown file with TOML or YAML front matter under your content folder (`content/notes/` by default) in your blog repository as a single commit, on your chosen branch or the repository's default branch, then posts the note and its link to the Mastodon account you connected on `/settings` (if you connected one; a Mastodon failure never fails the publish). Drafts are committed with `draft: true` (`published: false` on Jekyll) and get no link. These are per-user settings with the defaults above; draft mode is off by default. Picking Jekyll on `/settings` fills in its conventions for the fields you haven't changed: `_posts`, `{yyyy}-{mm}-{dd}-{slug}.md`, YAML, photos in `assets/images` linked as `/assets/images`, and `layout: post`.

The post link comes from your URL template, which can use `{yyyy}`, `{mm}`, `{dd}` and `{slug}`. Without one it is `<HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/`.

AI suggestions are optional: each user connects their own OpenRouter account on `/settings`, and without one the composer asks for a title and tags. See [`CLAUDE.md`](CLAUDE.md) for the project's direction and conventions, and [`SECURITY.md`](SECURITY.md) for what the service stores, how it is protected and how to report a vulnerability.

## Run it locally

You need the Node version in [`.nvmrc`](.nvmrc) and npm, and Docker if you want Postgres.

1. Install dependencies:

   ```sh
   npm ci
   ```

2. Copy the example environment file and fill it in:

   ```sh
   cp env.example .env
   ```

   [`env.example`](env.example) lists the variables that [`config.js`](config.js) reads: the GitHub token and blog repository, the GitHub App used for sign-in (`GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG`) and the logins allowed to sign in (`GITHUB_ALLOWED_LOGINS`), the session secret, the database (sign-in needs it), and your Hugo site's host. Mastodon and OpenRouter are connected per user on `/settings`, not through environment variables. Never commit `.env`.

3. Start the dev server:

   ```sh
   npm start
   ```

   Then open http://localhost:3000.

### Postgres (optional)

Sign-in stores users in Postgres, so you need it to sign in. Without `DATABASE_URL` the app starts and keeps sessions in memory, but the GitHub callback fails. To use Postgres, as production does:

1. `npm run db:up` starts Postgres 17 from `docker-compose.yml` on `localhost:5432` (user, password and database are all `notes`).
2. Set `DATABASE_URL=postgres://notes:notes@localhost:5432/notes` in `.env`.
3. `npm run db:migrate` applies the SQL files in `migrations/` that have not run yet, in name order. Applied migrations are recorded in the `schema_migrations` table.
4. `npm start`. Sessions are now stored in the `session` table (`connect-pg-simple`), so they survive restarts.

Add a schema change as a new file such as `migrations/002_add_something.sql`; never edit one that has already run.

Stop the database with `docker compose down` (add `-v` to delete its data).

### Bluesky OAuth (optional)

Bluesky uses atproto OAuth. Without `BLUESKY_OAUTH_PRIVATE_KEY` the Bluesky features stay hidden and `/oauth/bluesky/client-metadata.json` and `/oauth/bluesky/jwks.json` return 404. Bluesky also needs `DATABASE_URL`.

In production the app is a confidential client: its `client_id` is `<host>/oauth/bluesky/client-metadata.json`, it authenticates with `private_key_jwt` using the key's public half from `/oauth/bluesky/jwks.json`, and its redirect URI is `<host>/oauth/bluesky/callback`, built from the request host.

For local development:

1. Generate a key and put the printed line in `.env` as `BLUESKY_OAUTH_PRIVATE_KEY`:

   ```sh
   node -e "require('@atproto/oauth-client-node').JoseKey.generate(['ES256'],'bluesky-1').then(k=>console.log(JSON.stringify(k.privateJwk)))"
   ```

2. Open the app at http://127.0.0.1:3000, not `localhost`. On a loopback host the app uses atproto's loopback client instead (`client_id` `http://localhost?redirect_uri=…&scope=…`, redirect `http://127.0.0.1:3000/oauth/bluesky/callback`, no client authentication), so authorization servers never need to reach your machine. The session cookie is set for the host you opened, so the callback on `127.0.0.1` only finds your session if you started there.

Generating the production key and storing it in Secret Manager is done by the owner, not in this repository.

| Variable                    | Purpose                                                                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`              | Postgres connection string. Sessions use Postgres when set, memory otherwise.                                                                                         |
| `TEST_DATABASE_URL`         | Postgres for the database tests. They create and drop their own schema. Without it those tests are skipped.                                                           |
| `NODE_ENV`                  | Set to `production` on Cloud Run so the session cookie is `Secure`. The cookie is always `httpOnly` and `SameSite=Lax`.                                               |
| `KMS_KEY_NAME`              | Cloud KMS key (`projects/…/locations/…/keyRings/…/cryptoKeys/…`) that wraps each user's data key for encrypted secrets.                                               |
| `LOCAL_MASTER_KEY`          | Development and tests only: 32 bytes, base64 (`openssl rand -base64 32`). The app refuses to start with it in production.                                             |
| `COMMIT_SHA`                | The deployed commit. The footer links its first 7 characters to GitHub. Ignored unless it is a 7–40 character hex SHA.                                                |
| `GITHUB_ALLOWED_LOGINS`     | Comma-separated GitHub logins allowed to sign in. Empty lets anyone sign in.                                                                                          |
| `GITHUB_APP_PRIVATE_KEY`    | The GitHub App's private key (PEM). Publishing mints short-lived tokens with it, limited to the user's chosen repo. Set the App's setup URL to `<host>/setup/github`. |
| `BLUESKY_OAUTH_PRIVATE_KEY` | Private ES256 JWK (JSON, with a `kid`) that signs Bluesky OAuth client assertions. Empty hides Bluesky.                                                               |
| `HUGO_HOST`                 | The published blog. Users without their own post URL template get links of the form `<HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/`.                                     |

## Scripts

| Command              | What it does                                            |
| -------------------- | ------------------------------------------------------- |
| `npm start`          | Dev server with reload (http://localhost:3000)          |
| `npm run check`      | Formatting check, lint and tests (run this one)         |
| `npm test`           | Tests with Vitest                                       |
| `npm run test:watch` | Tests in watch mode                                     |
| `npm run lint`       | ESLint                                                  |
| `npm run format`     | Format everything with Prettier                         |
| `npm run db:up`      | Start the local Postgres from `docker-compose.yml`      |
| `npm run db:migrate` | Apply pending migrations to the `DATABASE_URL` database |

To include the database tests:

```sh
npm run db:up
TEST_DATABASE_URL=postgres://notes:notes@localhost:5432/notes npm test
```

A production image builds from the [`Dockerfile`](Dockerfile) with `docker build .`.

## Roadmap

The app is becoming a free, open-source, managed hosted service that anyone can use:

- **GitHub App sign-in**: install the app on one Hugo or Jekyll repository only. Publishing uses short-lived installation tokens scoped to that repository, and no GitHub tokens are stored.
- **Mastodon OAuth**: connect your account on any instance, asking only for the `write:statuses` and `write:media` scopes (to share the note's photos), plus `profile` where the instance supports it so the app can show which account is connected.
- **Connect OpenRouter for AI (optional)**: sign in to OpenRouter through OAuth and pick a model; suggestions are billed to your OpenRouter account.
- **Encrypted secrets**: per-user secrets are stored with envelope encryption (AES-256-GCM, with a per-user data key wrapped by Cloud KMS).

The work is tracked in the [open `task` issues](https://github.com/christosgkoros/homepost/issues?q=is%3Aissue+is%3Aopen+label%3Atask).

## License

[GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). If you run a modified version as a network service, the AGPL requires you to offer its source code to its users.
