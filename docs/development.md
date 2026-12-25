# Development

How to run Homepost on your own machine. The [README](../README.md#host-it-yourself) has the quick start; [`CLAUDE.md`](../CLAUDE.md) has the project's conventions.

## Settings

[`config.js`](../config.js) reads every variable below; [`env.example`](../env.example) lists them with comments. Copy it to `.env` and fill it in, and never commit `.env`. Mastodon, Bluesky and OpenRouter are connected per user on `/settings`, not through variables.

| Variable                    | Purpose                                                                                                                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`             | The GitHub App used for sign-in and publishing. Its callback URL is `<host>/auth/github/callback`, its setup URL `<host>/setup/github`, and it needs Contents read & write.                                            |
| `GITHUB_APP_CLIENT_ID`      | The App's OAuth client ID, for sign-in.                                                                                                                                                                                |
| `GITHUB_APP_CLIENT_SECRET`  | The App's OAuth client secret.                                                                                                                                                                                         |
| `GITHUB_APP_SLUG`           | The App's URL name, for the install link.                                                                                                                                                                              |
| `GITHUB_APP_WEBHOOK_SECRET` | The App's webhook secret. Webhook URL `<host>/webhooks/github`, with the Installation and Installation repositories events. Every webhook gets 401 while it is empty.                                                  |
| `GITHUB_APP_PRIVATE_KEY`    | The App's private key (PEM; multi-line, or one line with `\n`). Publishing mints short-lived tokens with it, limited to the user's chosen repository.                                                                  |
| `GITHUB_ALLOWED_LOGINS`     | Comma-separated GitHub logins allowed to sign in. Empty lets anyone sign in.                                                                                                                                           |
| `SESSION_SECRET`            | Signs the session cookie. Optional outside production: generated on first start (see [Local secrets](#local-secrets)).                                                                                                 |
| `DATABASE_URL`              | Postgres for users, settings and sessions. Empty outside production: an embedded Postgres in `HOMEPOST_DATA_DIR` (see [Database](#database)).                                                                          |
| `HOMEPOST_DATA_DIR`         | The embedded Postgres's data folder, used only while `DATABASE_URL` is empty outside production. Default `.homepost-data/` in the repo (gitignored), created with mode 0700.                                           |
| `TEST_DATABASE_URL`         | Postgres for the database tests, which create and drop their own schema. Empty runs them on an in-memory embedded Postgres instead.                                                                                    |
| `NODE_ENV`                  | `production` on Cloud Run, so the session cookie is `Secure`. The cookie is always `httpOnly` and `SameSite=Lax`.                                                                                                      |
| `KMS_KEY_NAME`              | Cloud KMS key (`projects/…/locations/…/keyRings/…/cryptoKeys/…`) that wraps each user's data key for encrypted secrets. Set this or `LOCAL_MASTER_KEY`.                                                                |
| `LOCAL_MASTER_KEY`          | Development and tests only: 32 bytes, base64 (`openssl rand -base64 32`). The app refuses to start with it in production. Optional outside production: generated on first start (see [Local secrets](#local-secrets)). |
| `BLUESKY_OAUTH_PRIVATE_KEY` | Private ES256 JWK (JSON on one line, with a `kid`) that signs Bluesky OAuth client assertions. Empty hides Bluesky in production; locally 127.0.0.1 needs none. See [Bluesky OAuth](#bluesky-oauth-optional).          |
| `HUGO_HOST`                 | The published blog. Users without their own post URL template get links of the form `<HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/`.                                                                                      |
| `PUBLIC_URL`                | Optional: the service's public address, such as `https://homepost.site`, for the landing page's `og:url` and canonical link. Empty leaves them out.                                                                    |
| `COMMIT_SHA`                | The deployed commit. The footer links its first 7 characters to GitHub. Ignored unless it is a 7–40 character hex SHA.                                                                                                 |

### Local secrets

Outside production you can leave `SESSION_SECRET` and `LOCAL_MASTER_KEY` empty. On first start the app generates whichever is missing (`LOCAL_MASTER_KEY` only when `KMS_KEY_NAME` is empty too) with `node:crypto`, saves them in `HOMEPOST_DATA_DIR/secrets.json` (mode 0600) and reads the same values back on later starts. Values set in the environment always win over the file. Startup logs one line saying the secrets were created or loaded, never the values.

Keep the file with the rest of the data folder: the master key in it decrypts the secrets stored in the database. If the file can't be read or isn't valid, the app stops with a message instead of replacing the keys. In production (`NODE_ENV=production`) nothing is generated or read from the data folder.

### Local GitHub App

Outside production you don't have to create a GitHub App by hand. While `GITHUB_APP_ID` is empty and none is saved, every page (but static files and `/healthz`) sends you to `/setup/local`. Its "Create my GitHub App" button posts a preset [manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest) to GitHub: a private App with Contents read & write and Metadata read, the callback, setup and redirect URLs on `PUBLIC_URL` (or the address you opened), and webhooks off, since GitHub can't reach your machine. After you confirm on github.com, the app trades GitHub's one-time code for the App's ID, slug, client ID and secret and private key, saves them in `HOMEPOST_DATA_DIR/github-app.json` (mode 0600, never logged) and sends you to install the App on your blog repository, then to sign in.

On later starts `config.js` reads the file whenever `GITHUB_APP_ID` is empty; any `GITHUB_APP_*` value in the environment wins. `GITHUB_ALLOWED_LOGINS` then defaults to the App's owner, so only you can sign in. Delete the file (and the App on GitHub) to start over. In production `/setup/local` is 404 and the file is never read or written.

## Database

Users, settings and sessions live in Postgres.

### Embedded (no setup)

Leave `DATABASE_URL` empty and `npm start` runs [PGlite](https://pglite.dev) (Postgres compiled to WebAssembly) inside the app. It keeps its data in `HOMEPOST_DATA_DIR` (default `.homepost-data/` in the repo, gitignored, created with mode 0700), applies pending migrations before it listens, and logs one line saying where the data is. Sessions are stored there too, so they survive restarts. Delete the folder to start over.

It is one connection in one process: requests take turns, and only one app may use a data folder at a time. In production (`NODE_ENV=production`) the app never loads PGlite: an empty `DATABASE_URL` behaves as it always has (sessions in memory, so sign-in fails), so set it there.

### Your own Postgres

1. `npm run db:up` starts Postgres 17 from `docker-compose.yml` on `localhost:5432` (user, password and database are all `notes`).
2. Set `DATABASE_URL=postgres://notes:notes@localhost:5432/notes` in `.env`.
3. `npm run db:migrate` applies the SQL files in `migrations/` that have not run yet, in name order, and records them in the `schema_migrations` table.
4. `npm start`. Sessions are stored in the `session` table (`connect-pg-simple`), so they survive restarts.

Add a schema change as a new file such as `migrations/002_add_something.sql`; never edit one that has already run. Stop the database with `docker compose down` (add `-v` to delete its data).

## Bluesky OAuth (optional)

Bluesky uses atproto OAuth and needs `DATABASE_URL`. Without `BLUESKY_OAUTH_PRIVATE_KEY`, `/oauth/bluesky/client-metadata.json` and `/oauth/bluesky/jwks.json` return 404, and in production the Bluesky features stay hidden.

In production the app is a confidential client: its `client_id` is `<host>/oauth/bluesky/client-metadata.json`, it authenticates with `private_key_jwt` using the key's public half from `/oauth/bluesky/jwks.json`, and its redirect URI is `<host>/oauth/bluesky/callback`, built from the request host.

For local development you need no key. Open the app at http://127.0.0.1:3000 (or `http://[::1]:3000`), not `localhost`. On those hosts the app uses atproto's loopback client (`client_id` `http://localhost?redirect_uri=…&scope=…`, redirect `http://127.0.0.1:3000/oauth/bluesky/callback`, no client authentication, so no key), and authorization servers never need to reach your machine. The session cookie is set for the host you opened, so the callback on `127.0.0.1` only finds your session if you started there; on `localhost`, `/settings` says to open `127.0.0.1` instead of offering to connect. Without a key, Bluesky stays hidden on any other host, and when `NODE_ENV` is `production`.

To try the confidential client's documents locally, generate a key and put the printed line in `.env` as `BLUESKY_OAUTH_PRIVATE_KEY`:

```sh
node -e "require('@atproto/oauth-client-node').JoseKey.generate(['ES256'],'bluesky-1').then(k=>console.log(JSON.stringify(k.privateJwk)))"
```

The production key is generated and stored in Secret Manager by the owner, not in this repository.

## Scripts

| Command              | What it does                                                             |
| -------------------- | ------------------------------------------------------------------------ |
| `npm start`          | Dev server with reload (http://localhost:3000)                           |
| `npm run check`      | Formatting check, lint, type check, knip, tests and audit (run this one) |
| `npm run typecheck`  | Type check `util/` and `db/` with `tsc` (no output files)                |
| `npm run knip`       | Fail on unused files, exports and dependencies                           |
| `npm test`           | Tests with Vitest, with a coverage floor                                 |
| `npm run audit`      | Fail on high or critical production advisories                           |
| `npm run test:watch` | Tests in watch mode                                                      |
| `npm run test:e2e`   | Browser tests with Playwright and axe (not part of `npm run check`)      |
| `npm run lint`       | ESLint                                                                   |
| `npm run format`     | Format everything with Prettier                                          |
| `npm run db:up`      | Start the local Postgres from `docker-compose.yml`                       |
| `npm run db:migrate` | Apply pending migrations to the `DATABASE_URL` database                  |

The database tests (`db/*.test.js`, `util/secrets.test.js`) run on an in-memory embedded Postgres by default. CI runs them against real Postgres; to do the same:

```sh
npm run db:up
TEST_DATABASE_URL=postgres://notes:notes@localhost:5432/notes npm test
```

The tests never read `.env` (`config.js` skips it under Vitest), so they give the same result on any machine; pass variables such as `TEST_DATABASE_URL` on the command line as above.

`npm test` also enforces a coverage floor: it fails when line, branch, function or statement coverage drops below the `thresholds` in [`vitest.config.mjs`](../vitest.config.mjs).
Raise those numbers when coverage goes up; never lower them.

`npm run audit` ([`scripts/audit.mjs`](../scripts/audit.mjs)) runs `npm audit --omit=dev` and fails on any `high` or `critical` advisory in production dependencies that [`audit-allowlist.json`](../audit-allowlist.json) does not accept. It also fails when an allowance is past its `reviewBy` date, and when the npm registry can't be reached (it says so; rerun later). To accept an advisory you can't fix yet:

1. Open a `task` issue that tracks the fix.
2. Add `{ "ghsa": "GHSA-…", "package": "<name>", "reason": "<why, with the issue link>", "reviewBy": "<YYYY-MM-DD, at most 60 days out>" }` to `audit-allowlist.json`; the failing audit prints the GHSA id and package.
3. When the date passes, fix the advisory or review it again and move the date.

`npm run knip` ([knip](https://knip.dev), configured in [`knip.jsonc`](../knip.jsonc)) fails on files nothing imports, exports nothing reads and dependencies nothing requires. Delete what it finds. If a finding is wrong, ignore it in `knip.jsonc` with a comment saying why. Knip can't see `ns.name` after `const ns = require("./x")`, so a few files have their export check turned off there. To clear one of those entries, destructure at the places that read it.

`npm run typecheck` type checks the JavaScript in `util/` and `db/` (not their tests) with `tsc` and `checkJs`, so new code there must pass it; add JSDoc types where inference falls short, and never `// @ts-ignore` without a comment saying why.
To check more of the app, add its folder to `include` in [`tsconfig.json`](../tsconfig.json) and fix what `npm run typecheck` finds.

## Browser tests

`npm run test:e2e` runs the specs in [`e2e/`](../e2e) in Chromium, 360 px and 1280 px wide. Install the browser once with `npx playwright install chromium`. [`playwright.config.js`](../playwright.config.js) starts [`e2e/server.js`](../e2e/server.js) on a free port: the real `app.js` with GitHub, Mastodon, Bluesky, OpenRouter and Postgres faked, every outgoing `fetch` refused, none of `.env` used, and `GET /__e2e/sign-in?next=/path` to sign in a fake user. Nothing in `bin/www` or `app.js` loads it (`app.test.js` checks).

Specs use `test` from [`e2e/fixtures.js`](../e2e/fixtures.js), which fails on any browser console error or uncaught page error, and on `serious` or `critical` axe violations: call `expectAccessible(page)` after each page loads (the last page is checked anyway). A failure keeps a trace in `test-results/`; open it with `npx playwright show-trace <path>`. CI's `e2e` job runs them on every PR (and the agent loop waits for it), but run them yourself when you change views, styles or `public/javascripts/`. When it fails, the run's `playwright-report` artifact holds the HTML report and the traces.

A production image builds from the [`Dockerfile`](../Dockerfile) with `docker build .`.
