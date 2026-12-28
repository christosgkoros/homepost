# Development

How to run Homepost on your own machine, and how to host it for others. The [README](../README.md#run-it-for-yourself) has the quick start; [`CLAUDE.md`](../CLAUDE.md) has the project's conventions.

## Running it for yourself

On a fresh clone, `npm ci` and `npm start` are enough. With no `.env` the first start creates `.homepost-data/` (or `HOMEPOST_DATA_DIR`), generates the [local secrets](#local-secrets), opens the [embedded Postgres](#embedded-no-setup) and applies its migrations, then logs `Open http://127.0.0.1:3000 to set up Homepost`. That page [creates your GitHub App](#local-github-app); after you install it and sign in, setup asks for your site's settings, and `/settings` connects Mastodon, Bluesky and OpenRouter. Later starts reuse the same folder.

### Who can reach it

Outside production the server listens on `127.0.0.1` only, because the data folder holds credentials: the GitHub App's private key and client secret, and the master key that decrypts your Mastodon, Bluesky and OpenRouter tokens. Set `HOST` to listen elsewhere, such as `HOST=0.0.0.0` for every interface. That exposes Homepost to anyone who can reach your machine on that port (your Wi-Fi, for example), over plain HTTP: they still have to sign in with a GitHub account the App allows (only its owner, by default), but the session cookie and everything you type travel unencrypted. Open it at `http://127.0.0.1:3000` all the same, since Bluesky only works on 127.0.0.1 and `[::1]`. In production (`NODE_ENV=production`) the default is every interface, as Cloud Run needs.

### Starting over

Stop the server and delete `.homepost-data/` (or your `HOMEPOST_DATA_DIR`): the next `npm start` begins again from the setup page. The GitHub App you created stays on github.com, so delete it there by hand (Settings > Developer settings > GitHub Apps > your App > Advanced > Delete GitHub App), and disconnect Homepost from Mastodon, Bluesky and OpenRouter there too if you had connected them.

### Health check

`GET /health` answers `200 ok` as `text/plain` (`Cache-Control: no-store`) for uptime checks: it runs before sessions and the request log, so it sets no cookie, writes no log line and doesn't touch the database.

It isn't the more usual `/healthz` because Cloud Run reserves some paths that end in `z` and its front end answers them with its own 404, so a request to `/healthz` never reaches the app. There's no `/healthz` alias.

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
| `HOST`                      | The interface the server listens on. Default `127.0.0.1` outside production and every interface in production. `0.0.0.0` exposes it to your network (see [Who can reach it](#who-can-reach-it)).                       |
| `PORT`                      | The port the server listens on. Default `3000`.                                                                                                                                                                        |
| `NODE_ENV`                  | `production` on Cloud Run, so the session cookie is `Secure`. The cookie is always `httpOnly` and `SameSite=Lax`.                                                                                                      |
| `KMS_KEY_NAME`              | Cloud KMS key (`projects/…/locations/…/keyRings/…/cryptoKeys/…`) that wraps each user's data key for encrypted secrets. Set this or `LOCAL_MASTER_KEY`.                                                                |
| `LOCAL_MASTER_KEY`          | Development and tests only: 32 bytes, base64 (`openssl rand -base64 32`). The app refuses to start with it in production. Optional outside production: generated on first start (see [Local secrets](#local-secrets)). |
| `BLUESKY_OAUTH_PRIVATE_KEY` | Private ES256 JWK (JSON on one line, with a `kid`) that signs Bluesky OAuth client assertions. Empty hides Bluesky in production; locally 127.0.0.1 needs none. See [Bluesky OAuth](#bluesky-oauth-optional).          |
| `HUGO_HOST`                 | The published blog. Users without their own post URL template get links of the form `<HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/`.                                                                                      |
| `PUBLIC_URL`                | Optional: the service's public address, such as `https://homepost.site`, for the landing page's `og:url` and canonical link. Empty leaves them out. Running it for yourself, see [`phone.md`](phone.md).               |
| `COMMIT_SHA`                | The deployed commit. The footer links its first 7 characters to GitHub. Ignored unless it is a 7–40 character hex SHA.                                                                                                 |

### Local secrets

Outside production you can leave `SESSION_SECRET` and `LOCAL_MASTER_KEY` empty. On first start the app generates whichever is missing (`LOCAL_MASTER_KEY` only when `KMS_KEY_NAME` is empty too) with `node:crypto`, saves them in `HOMEPOST_DATA_DIR/secrets.json` (mode 0600) and reads the same values back on later starts. Values set in the environment always win over the file. Startup logs one line saying the secrets were created or loaded, never the values.

Keep the file with the rest of the data folder: the master key in it decrypts the secrets stored in the database. If the file can't be read or isn't valid, the app stops with a message instead of replacing the keys. In production (`NODE_ENV=production`) nothing is generated or read from the data folder.

### Local GitHub App

Outside production you don't have to create a GitHub App by hand. While `GITHUB_APP_ID` is empty and none is saved, every page (but static files and `/health`) sends you to `/setup/local`. Its "Create my GitHub App" button posts a preset [manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest) to GitHub: a private App with Contents read & write and Metadata read, the callback, setup and redirect URLs on `PUBLIC_URL` (or the address you opened), and webhooks off, since GitHub can't reach your machine. After you confirm on github.com, the app trades GitHub's one-time code for the App's ID, slug, client ID and secret and private key, saves them in `HOMEPOST_DATA_DIR/github-app.json` (mode 0600, never logged) and sends you to install the App on your blog repository, then to sign in.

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

| Command               | What it does                                                             |
| --------------------- | ------------------------------------------------------------------------ |
| `npm start`           | Dev server with reload (http://127.0.0.1:3000)                           |
| `npm run check`       | Formatting check, lint, type check, knip, tests and audit (run this one) |
| `npm run typecheck`   | Type check `util/` and `db/` with `tsc` (no output files)                |
| `npm run knip`        | Fail on unused files, exports and dependencies                           |
| `npm test`            | Tests with Vitest, with a coverage floor                                 |
| `npm run audit`       | Fail on high or critical production advisories                           |
| `npm run test:watch`  | Tests in watch mode                                                      |
| `npm run test:e2e`    | Browser tests with Playwright and axe (not part of `npm run check`)      |
| `npm run lint`        | ESLint                                                                   |
| `npm run format`      | Format everything with Prettier                                          |
| `npm run db:up`       | Start the local Postgres from `docker-compose.yml`                       |
| `npm run db:migrate`  | Apply pending migrations to the `DATABASE_URL` database                  |
| `npm run demo:record` | Record the landing page's demo video (needs `ffmpeg`; see Demo video)    |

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

## Social preview image

[`docs/images/social-preview.svg`](images/social-preview.svg) is the card shown when the repo or the landing page is shared; the landing page serves its PNG export as `og:image`. After changing the SVG, export it again with Playwright's Chromium (`npx playwright install chromium` once) and commit both:

```sh
npm run social-preview
```

The README hero ([`hero-light.svg`](images/hero-light.svg) and [`hero-dark.svg`](images/hero-dark.svg), which differ only in palette) and the social card are hand-written SVG, where nothing wraps or clips text. [`e2e/images.spec.js`](../e2e/images.spec.js) fails when a label runs out of the box it is drawn in.

Then upload the PNG as the repo's social preview (Settings → General → Social preview).

## Demo video

The landing page plays a short story, about 21 seconds and looping, in five captioned steps: "Write a note", "Publish", "It's a Markdown file in your repo", "Your site rebuilds as usual" and "Shared with a link back". The README shows four of its frames as a storyboard. [`scripts/demo-record.mjs`](../scripts/demo-record.mjs) makes it in two passes. First it starts [`e2e/server.js`](../e2e/server.js) (the browser tests' fakes, so nothing leaves the machine) and drives Playwright's Chromium as a 390×844 phone at 2× pixel density through the composer and the success page (with a private repository, so the composer has no drafts warning). Then it composes the video on a stage page, [`scripts/demo-stage.pug`](../scripts/demo-stage.pug), 540×675 at 2× (1080×1350, 4:5, which also suits a Mastodon or Bluesky attachment), with the app's own stylesheet: the composer's screenshots in a phone frame, then the landing page's hero markup (`+landingHeroArt`) for the Markdown file and the Mastodon and Bluesky cards, so they can't drift from the hero, and a post on `yourname.example` drawn with the hero's classes. Each caption sits in a band above the content, never on it, and each step fades out before the next fades in. The app itself can't be framed (`frame-ancestors 'none'`), hence the screenshots. Re-record it after any visible change to the composer, the success page or the hero, then commit the files it writes:

```sh
brew install ffmpeg   # once; or apt install ffmpeg, or winget install ffmpeg
npx playwright install chromium   # once
npm run demo:record
```

It doesn't use Playwright's `recordVideo`, which captures at the viewport's CSS size whatever the pixel density. Every frame is a screenshot (780×1688 of the composer, then 1080×1350 of the stage), taken when the script says so, and the timing comes from frame counts at 30 fps, never from waits on the clock, so the same code gives the same video. [`scripts/demo-timeline.mjs`](../scripts/demo-timeline.mjs) has the pure helpers that make the motion, with unit tests: typing a few characters a frame with small seeded variations and a beat after each sentence, scrolling eased over several frames, the soft circle that shows where a control is tapped, and the story's steps with their fades, the last fading back into the first so the loop doesn't jump. The pages' own transitions are off (reduced motion), so nothing moves between frames unless the script moves it.

It writes `public/videos/demo.mp4` (H.264, 30 fps, `yuv420p`, CRF 20 with `-preset slow`, `+faststart`), `public/videos/demo.webm` (VP9 at matching quality, CRF 30), `public/videos/demo-poster.jpg` (the 2× frame of the Markdown file) and `docs/images/demo-storyboard.jpg` (four key frames side by side, 1440 px wide, for the README, since GitHub doesn't play committed videos; it links to the landing page's `#demo`). It stops before recording when `ffmpeg` isn't on the PATH, and fails when the demo isn't 20 to 25 seconds or a file is over its size budget (3 MB for each video, 250 KB for the poster, 600 KB for the storyboard); when a file is over, shorten the holds rather than raising the CRF. CI never runs it; `util/demoVideo.test.js` checks the committed files' sizes and the README's storyboard.

Before committing a new recording, look at the frames it saves in `test-results/demo-review/` (gitignored): `at-*.png`, one every two seconds from the MP4, `tap-*.png`, each tap with its circle fully shown, and `steps.txt`, when each step starts and ends. Nothing should be blurry, clipped or overlapping, and the top bar should fit. `npm run test:e2e` empties `test-results/`, so look before running it.

The landing page links the files with a hash of each (`util/demoVideo.js`), so `/videos/` is cached for a year and a new recording reaches visitors at once. `public/javascripts/landing.js` plays the video only while it is on screen and the visitor hasn't asked for reduced motion.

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

## Hosting it for others

Running Homepost as a service for other people (as [homepost.site](https://homepost.site) does) takes the long way: your own Postgres, settings in `.env` or your host's environment, and a GitHub App made by hand.

1. Copy [`env.example`](../env.example) to `.env` and fill it in (see [Settings](#settings)); never commit it. Create the GitHub App yourself with the callback, setup and webhook URLs listed there, and set the `GITHUB_APP_*` variables; leave `GITHUB_ALLOWED_LOGINS` empty to let anyone sign in.
2. Set `DATABASE_URL` to your Postgres and run `npm run db:migrate` (see [Your own Postgres](#your-own-postgres)).
3. Set `KMS_KEY_NAME` for the encrypted secrets (`LOCAL_MASTER_KEY` is refused in production), a long random `SESSION_SECRET`, and `BLUESKY_OAUTH_PRIVATE_KEY` to offer Bluesky (see [Bluesky OAuth](#bluesky-oauth-optional)).
4. Run it with `NODE_ENV=production`: it then never generates secrets, reads the data folder or loads the embedded Postgres, and listens on every interface.

A production image builds from the [`Dockerfile`](../Dockerfile) with `docker build .`; it sets `NODE_ENV=production` and exposes port 3000 (`PORT` overrides it). Homepost itself runs on Cloud Run from that image, with the variables above as Cloud Run environment variables and secrets. A `v*` tag deploys it through the [`Release`](../.github/workflows/release.yml) workflow, which also attests the image's build provenance ([`SECURITY.md`](../SECURITY.md#build-provenance)).

To release:

1. Move the changes under `## [Unreleased]` in [`CHANGELOG.md`](../CHANGELOG.md) into a dated `## [X.Y.Z] - YYYY-MM-DD` section, with its compare link at the bottom, in a PR, and merge it.
2. Apply any new migrations to the production database (`npm run db:migrate` with its `DATABASE_URL`): a deploy doesn't run them, and new code may need them.
3. Tag the merge commit and push the tag: `git tag -a vX.Y.Z -m vX.Y.Z <sha> && git push origin refs/tags/vX.Y.Z`.

The workflow builds, attests and deploys the image, then creates the GitHub Release `Homepost X.Y.Z` with that changelog section as its notes, followed by the image digest, the `gh attestation verify` command and a link comparing it with the previous tag. Without a section for the version it uses GitHub's generated notes and warns in the run summary. A release that already exists for the tag is left as it is.

Looking users up, suspending someone, ending their sessions and deleting their data on request are done by hand with SQL: see the [operations runbook](operations.md).
