# Project guide for agents

Homepost: post from your phone to your own Hugo site, then to Mastodon. Write a short note, let AI suggest a title and tags, commit it to a Hugo blog's GitHub repo and share it on Mastodon.

## Status and direction

Today it is a **single-user** app: one Google account may sign in, and the blog repo, Mastodon account and AI key all come from env vars (`config.js`). It runs on Cloud Run from the `Dockerfile`.

It is becoming an **open-source (AGPL-3.0) managed hosted service** that anyone can use for free:

- Sign in with a **GitHub App** installed on one Hugo repo only. Publishing uses short-lived installation tokens scoped to that repo; no GitHub tokens are stored.
- Connect **Mastodon** per instance through OAuth with the `write:statuses` and `write:media` scopes (post statuses and attach the note's photos), plus `profile` (read the connected account's own profile, to show who is connected) on instances that support it (Mastodon 4.3+). Nothing broader.
- Optionally connect **OpenRouter** through OAuth (PKCE) for suggestions, and pick a model. It is the only AI provider for now: users never paste base URLs or API keys, and OpenRouter bills their own credits (or their own provider key through its BYOK).
- Per-user secrets (Mastodon token, OpenRouter key) are stored in Postgres with envelope encryption: AES-256-GCM, a per-user data key wrapped by Cloud KMS, and `user_id` + field name as additional authenticated data.
- Every server-side call to a user-supplied URL goes through SSRF guards (https only, no private/loopback/link-local addresses, no redirects, timeouts, size limits).

The work is tracked as `task` issues, in order. Keep the single-user env-var setup working until the issue that replaces it says otherwise.

## Stack

- Node (version in `.nvmrc`), Express 4, CommonJS (`require`), plain JavaScript
- Jade templates in `views/`, static assets in `public/` (`public/javascripts/composer.js` is a browser script)
- Passport with Google OAuth for sign-in (`auth/`)
- `openai` SDK for title/tag suggestions (`util/ai.js`)
- GitHub contents API over `fetch` for publishing (`util/github.js`, `util/hugo.js`)
- Mastodon statuses API over `fetch` (`util/social.js`)
- Vitest for tests (`*.test.js` next to the code they test), ESLint (`@eslint/js` recommended) and Prettier
- npm is the package manager

## Layout

| Path                 | What it does                                                       |
| -------------------- | ------------------------------------------------------------------ |
| `bin/www`            | HTTP server entry point                                            |
| `app.js`             | Express app: sessions, Passport, routes, error handler             |
| `config.js`          | Reads every env var; document new ones in `env.example`            |
| `routes/index.js`    | Sign-in page, composer, suggest-or-publish form handler            |
| `routes/auth.js`     | Google OAuth routes and logout                                     |
| `util/formatting.js` | Slugs, date paths, tag parsing (pure functions)                    |
| `util/hugo.js`       | Builds the note's TOML front matter and path under `content/notes` |
| `util/github.js`     | Creates or updates a file in the repo as one commit                |
| `util/ai.js`         | One structured-output call that returns a title and tags           |
| `util/social.js`     | Posts the note and its link to Mastodon                            |

## Commands

| Task                                        | Command                                                |
| ------------------------------------------- | ------------------------------------------------------ |
| Dev server (needs a filled-in `.env`)       | `npm start` (http://localhost:3000)                    |
| All checks (run before saying you are done) | `npm run check`                                        |
| Tests                                       | `npm test` (watch: `npm run test:watch`)               |
| Lint                                        | `npm run lint`                                         |
| Format                                      | `npm run format`                                       |
| Production image                            | `docker build .`                                       |
| Agent loop (see below)                      | `npm run agent -- [--once] [--no-merge] [--issue <n>]` |

## How to work in this repo

1. **Work comes from GitHub issues labelled `task`.** Read the issue's acceptance criteria and "Out of scope" before starting.
2. **Plan first** for anything bigger than a small fix: list the files you will touch and the tests you will add, and get the plan approved.
3. **One task, one branch, one PR.** Branch names: `feat/…`, `fix/…`, `chore/…`. Never commit straight to `main`.
4. **Tests come with the change.** New behaviour gets a test; a bug fix gets a test that failed before the fix.
5. **Verify UI changes in a browser.** Start the dev server, look at the page, check the console for errors.
6. **Keep changes small.** If a task grows past ~400 changed lines, stop and propose splitting it.

## Definition of done

- `npm run check` passes, and `docker build .` succeeds when dependencies or the Dockerfile changed
- New or changed behaviour is covered by tests
- UI changes were checked in a browser
- The PR description says what changed, why, and how it was verified (use the PR template)

## Conventions

- Config and secrets come from environment variables read in `config.js`. Document every new one in `env.example` (not `.env.example`: managed settings deny reading `.env.*` files, so agents couldn't edit it); never commit `.env` files or keys.
- Never log secrets, tokens or full third-party API responses.
- Database schema changes come with a migration in the same PR.
- Calls to user-supplied URLs (such as Mastodon instances) go through the shared SSRF guard once it exists, never plain `fetch`.
- Prefer the platform (`fetch`, `node:crypto`) and existing dependencies over new packages. Say why in the PR when you add one.

## Unattended runs (the local agent loop)

`npm run agent` (`scripts/agent-loop.mjs`) works through open `task` issues that the owner opened, one at a time, in its own worktree at `.agent/loop` (gitignored) on a detached `origin/main`, so it never touches the files you are working on. It skips issues whose `Depends on #N` lines name an open issue. For each one it starts a fresh headless Claude Code session (project settings only) on an `agent/issue-<n>-<time>` branch, waits for CI, starts a fix session when CI's `check` or `e2e` job fails (up to 3 times), and squash-merges the PR itself when both are green, it changes no protected path and it stays under 600 changed lines. Claude never merges. When you run there:

- Nobody approves a plan: write it in the PR description instead of waiting.
- Work on the branch you were given, open the PR with `Closes #<issue>`, and fill in the PR template honestly. A PR that passes CI is merged without review.
- If the task is unclear, too big for one PR, or needs changes to `.github/`, `.claude/`, this file, `scripts/agent-loop.mjs`, the `Dockerfile`, secrets or real infrastructure (GitHub App settings, Cloud Run, KMS, the database), comment on the issue and stop instead.

Anything the loop won't finish gets the `needs-human` label and a comment, and the loop moves on to the next issue. It stops only when a session ends with neither a PR nor a comment (for example when `claude` is signed out). Remove the label to let it try again; add it to a PR to stop it merging. Transcripts go to `.agent/logs/` (gitignored).

## Boundaries

- Do not read or edit `.env` or other real secret files, or private keys (`*.pem`, such as the GitHub App key). The guard hook blocks them.
- Do not force-push, push to `main`, or skip hooks (`--no-verify`).
- Do not change CI, `.claude/` settings, the `Dockerfile` or this file unless the task is about them.
- Do not deploy, or change the GitHub App, Cloud Run, KMS or production database from a dev machine.
