# Development

How to run Homepost on your own machine. The [README](../README.md#host-it-yourself) has the quick start; [`CLAUDE.md`](../CLAUDE.md) has the project's conventions.

## Settings

[`config.js`](../config.js) reads every variable below; [`env.example`](../env.example) lists them with comments. Copy it to `.env` and fill it in, and never commit `.env`. Mastodon, Bluesky and OpenRouter are connected per user on `/settings`, not through variables.

| Variable                    | Purpose                                                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`             | The GitHub App used for sign-in and publishing. Its callback URL is `<host>/auth/github/callback`, its setup URL `<host>/setup/github`, and it needs Contents read & write. |
| `GITHUB_APP_CLIENT_ID`      | The App's OAuth client ID, for sign-in.                                                                                                                                     |
| `GITHUB_APP_CLIENT_SECRET`  | The App's OAuth client secret.                                                                                                                                              |
| `GITHUB_APP_SLUG`           | The App's URL name, for the install link.                                                                                                                                   |
| `GITHUB_APP_WEBHOOK_SECRET` | The App's webhook secret. Webhook URL `<host>/webhooks/github`, with the Installation and Installation repositories events. Every webhook gets 401 while it is empty.       |
| `GITHUB_APP_PRIVATE_KEY`    | The App's private key (PEM; multi-line, or one line with `\n`). Publishing mints short-lived tokens with it, limited to the user's chosen repository.                       |
| `GITHUB_ALLOWED_LOGINS`     | Comma-separated GitHub logins allowed to sign in. Empty lets anyone sign in.                                                                                                |
| `SESSION_SECRET`            | Signs the session cookie.                                                                                                                                                   |
| `DATABASE_URL`              | Postgres for users, settings and sessions. Sign-in needs it; without it sessions stay in memory.                                                                            |
| `TEST_DATABASE_URL`         | Postgres for the database tests, which create and drop their own schema. Empty skips them.                                                                                  |
| `NODE_ENV`                  | `production` on Cloud Run, so the session cookie is `Secure`. The cookie is always `httpOnly` and `SameSite=Lax`.                                                           |
| `KMS_KEY_NAME`              | Cloud KMS key (`projects/…/locations/…/keyRings/…/cryptoKeys/…`) that wraps each user's data key for encrypted secrets. Set this or `LOCAL_MASTER_KEY`.                     |
| `LOCAL_MASTER_KEY`          | Development and tests only: 32 bytes, base64 (`openssl rand -base64 32`). The app refuses to start with it in production.                                                   |
| `BLUESKY_OAUTH_PRIVATE_KEY` | Private ES256 JWK (JSON on one line, with a `kid`) that signs Bluesky OAuth client assertions. Empty hides Bluesky. See [Bluesky OAuth](#bluesky-oauth-optional).           |
| `HUGO_HOST`                 | The published blog. Users without their own post URL template get links of the form `<HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/`.                                           |
| `PUBLIC_URL`                | Optional: the service's public address, such as `https://homepost.site`, for the landing page's `og:url` and canonical link. Empty leaves them out.                         |
| `COMMIT_SHA`                | The deployed commit. The footer links its first 7 characters to GitHub. Ignored unless it is a 7–40 character hex SHA.                                                      |

## Postgres

Sign-in stores users in Postgres. Without `DATABASE_URL` the app starts with sessions in memory, but the GitHub callback fails.

1. `npm run db:up` starts Postgres 17 from `docker-compose.yml` on `localhost:5432` (user, password and database are all `notes`).
2. Set `DATABASE_URL=postgres://notes:notes@localhost:5432/notes` in `.env`.
3. `npm run db:migrate` applies the SQL files in `migrations/` that have not run yet, in name order, and records them in the `schema_migrations` table.
4. `npm start`. Sessions are stored in the `session` table (`connect-pg-simple`), so they survive restarts.

Add a schema change as a new file such as `migrations/002_add_something.sql`; never edit one that has already run. Stop the database with `docker compose down` (add `-v` to delete its data).

## Bluesky OAuth (optional)

Bluesky uses atproto OAuth and needs `DATABASE_URL`. Without `BLUESKY_OAUTH_PRIVATE_KEY` the Bluesky features stay hidden and `/oauth/bluesky/client-metadata.json` and `/oauth/bluesky/jwks.json` return 404.

In production the app is a confidential client: its `client_id` is `<host>/oauth/bluesky/client-metadata.json`, it authenticates with `private_key_jwt` using the key's public half from `/oauth/bluesky/jwks.json`, and its redirect URI is `<host>/oauth/bluesky/callback`, built from the request host.

For local development:

1. Generate a key and put the printed line in `.env` as `BLUESKY_OAUTH_PRIVATE_KEY`:

   ```sh
   node -e "require('@atproto/oauth-client-node').JoseKey.generate(['ES256'],'bluesky-1').then(k=>console.log(JSON.stringify(k.privateJwk)))"
   ```

2. Open the app at http://127.0.0.1:3000, not `localhost`. On a loopback host the app uses atproto's loopback client instead (`client_id` `http://localhost?redirect_uri=…&scope=…`, redirect `http://127.0.0.1:3000/oauth/bluesky/callback`, no client authentication), so authorization servers never need to reach your machine. The session cookie is set for the host you opened, so the callback on `127.0.0.1` only finds your session if you started there.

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

To include the database tests:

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

## Fixture builds

Unit tests check the files Homepost writes. [`scripts/fixture-build.mjs`](../scripts/fixture-build.mjs) checks that each generator actually builds them. It writes a titled note with a photo, an untitled note, a note whose tags have quotes and emoji, and a draft (where the generator offers drafts) into a starter site, using that generator's defaults and the real `publishNote`. Then it builds the site and fails if:

- the build fails
- a published note has no page
- the draft has a page
- the photo isn't in the output

Before writing, it sets up the way Homepost's setup does. It reads the starter's content schema (such as Astro's `src/content.config.ts`) into the settings, and finds the keys the site requires, from the schema or from the keys every existing post has. A note that misses one of those keys is refused, as the composer refuses it, and the script logs it and expects it to have no page. For example, Astro's blog template requires `title`, so the untitled note is refused there.

Hugo, Jekyll (minima) and Zola use the small sites in [`fixtures/sites/`](../fixtures/sites). Eleventy (eleventy-base-blog), Hexo (hexo-starter) and Astro (`examples/blog`) use the official starters, each fetched at the commit pinned in the script's `STARTERS`.

```sh
node scripts/fixture-build.mjs hugo   # or jekyll, eleventy, hexo, zola, astro
```

Each run needs that generator installed:

- **Hugo, Zola:** `hugo` or `zola` on `PATH`.
- **Jekyll:** Ruby 3.3 with `bundle`.
- **Eleventy, Hexo, Astro:** nothing, since the starter's own `package.json` installs them.

[`.github/workflows/fixture-build.yml`](../.github/workflows/fixture-build.yml) runs every generator when `util/`, the script or the fixtures change, and nightly. It pins Hugo's and Zola's versions. A generator in its matrix that Homepost has no preset for yet is skipped, with a warning.

When you add a generator preset, add its fixture: a site under `fixtures/sites/` or a pinned starter, plus a `BUILDS` entry and its `pageFor` case.

A production image builds from the [`Dockerfile`](../Dockerfile) with `docker build .`.
