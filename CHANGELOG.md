# Changelog

All notable changes to Homepost are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The landing page's "How it works" puts the demo video beside the three steps from 900px wide (above them on narrower screens), and highlights the step the video is showing. The video is never upscaled: about 440px wide on a desktop, so it fits an 800px tall window with the heading, and the content width on a phone, at most 75% of the screen's height. Its native controls give way to a small pause/play button over its corner; with reduced motion it stays on its poster until that button starts it, and without JavaScript it keeps its poster and native controls. Its caption describes the new steps.
- The demo video tells the whole story, in 4:5 (1080×1350) so the same file can be attached to Mastodon and Bluesky posts: a captioned phone frame on Homepost's background shows the note being written and published, then the note as a Markdown file in your repository, the post on your site, and the copies on Mastodon and Bluesky that link back, drawn with the landing page's hero markup. The landing page shows it at no more than 540px wide, and its figure is `#demo`. The README's low-resolution GIF is replaced by a sharp storyboard of four frames that links to it.
- The landing page's demo video is sharp and smooth: it is rendered from screenshots at 2× pixel density (780×1688) and assembled with `ffmpeg` at higher quality (H.264 CRF 20, VP9 CRF 30), instead of Playwright's 1× screen recording. Typing, scrolling and a soft tap indicator are timed by frame counts, so the same code gives the same video, and the demo's repository is private, so the composer's drafts warning is no longer in it. The landing page shows it at no more than 390px wide, so it is never upscaled. `npm run demo:record` also saves review frames in `test-results/demo-review/`.

### Fixed

- The signed-in top bar fits on one line on a phone: at 360 to 430px wide the mark, Settings, Account and Sign out no longer wrap or run off the edge. Below 600px wide the GitHub login is left to `/account` instead of being cut off, and below 400px the avatar is too. Each link is at least 44px tall and shows a focus ring. The signed-out bar is unchanged.

## [0.1.4] - 2026-12-28

### Added

- Share text and links to Homepost from Android's share sheet once it is installed: the manifest has a share target, and `GET /share` opens the composer with the shared text and link as the body. Signed out, the shared text is kept through sign-in. iOS Safari doesn't support sharing to web apps. See [docs/phone.md](docs/phone.md).
- Share photos to Homepost too: the share target is now a multipart `POST /share` that a service worker (`/sw.js`, registered by the composer) catches in the browser. It keeps the photos on the device, for an hour at most, until the composer puts them into its photo slots. The worker caches no pages. A share POST that reaches the server before the worker is installed is never read: the composer asks you to share again.
- For search engines: in production with `PUBLIC_URL` set, a `GET` or `HEAD` on another host (such as `www.` or the `*.run.app` URL) gets a 301 to the same path on `PUBLIC_URL` (never other methods or `/health`); `/`, `/privacy`, `/terms` and `/login` have a `<link rel="canonical">` on `PUBLIC_URL`; `GET /robots.txt` keeps crawlers out of the signed-in and flow paths; and `GET /sitemap.xml` lists the public pages when `PUBLIC_URL` is set.
- A short demo video on the landing page, under "How it works", of writing the hero's note on a phone and publishing it, and the same as a GIF in the README. It plays muted and looping while on screen, and stays on its poster with controls for visitors who ask for reduced motion. `npm run demo:record` records it again with Playwright and the browser tests' fakes, and converts it with `ffmpeg`. `/videos/` is cached for a year; the page links each file with its hash.

### Changed

- The hero picture on the landing page, in the README and on the social card shows the note as a Markdown file in your repository (`yourname/blog` › `content/2026/05/12/squeaky-gate-fixed.md`, with its front matter and the generators it works with), then "Your site rebuilds as usual", instead of a post in a browser window. `npm run social-preview` exports the social card's PNG with Playwright's Chromium, and `e2e/images.spec.js` checks that every label in the SVGs fits its box.
- The `Release` workflow creates the GitHub Release for each `v*` tag after it deploys, with that version's section of this file as its notes, followed by the image digest and how to verify it.

## [0.1.3] - 2026-12-26

### Added

- `/setup` and `/settings` suggest choosing "Only select repositories" on GitHub, with a link to the installation's settings, when the GitHub App was given all of your repositories. It is advice: setup still works.

### Changed

- The landing page, README and SECURITY.md say the App writes only to the repository you choose, and that "Only select repositories" keeps it from reaching the others.

### Fixed

- The repo picker lists every repository the App can see, sorted by name, up to 1,000; it used to stop at 100. Past 1,000 it says so and suggests choosing "Only select repositories".

## [0.1.2] - 2026-12-26

### Added

- The operator can suspend a GitHub account: it can't sign in, and a session it already has ends on its next request. Suspensions are kept by GitHub user id, so they outlast deleting the account (migration `020_suspended_github_users.sql`).
- An [operations runbook](docs/operations.md) with the SQL for looking up users, suspending and lifting suspensions, ending sessions and deleting data.

### Changed

- The health check moved from `GET /healthz` to `GET /health`: Cloud Run answers `/healthz` itself, so it never reached the app. `/healthz` is gone.

## [0.1.1] - 2026-12-26

### Added

- A terms of use page at `/terms`, linked from every footer next to Privacy, with an abuse contact: both pages show `CONTACT_EMAIL` as a mail link, or point to GitHub issues when it is empty.
- Security headers on every response: a strict Content Security Policy, frame protection, `X-Content-Type-Options`, a `Referrer-Policy`, and HSTS in production.
- A warning on drafts that, in a public repository, anyone can read them on GitHub.
- A `GET /healthz` route for the uptime check.

### Changed

- Releases build and deploy from the `Release` GitHub Actions workflow instead of a Cloud Build trigger, and each image gets a signed build provenance attestation that ties it to the tagged commit. SECURITY.md says how to verify one.
- The Settings page says "content" and "post" instead of "notes", including its example paths and photo names.
- SECURITY.md and the privacy page describe what is deployed: account deletion, the in-memory installation token cache, and the request logs and their 30-day retention.
- Responses no longer send the `X-Powered-By: Express` header.
- CI runs with a read-only GitHub token.

### Fixed

- OAuth codes no longer reach the request logs: they log the path without its query string.
- A title with no letters or digits (such as "!!!") no longer gives an empty slug, which made every such note on a day share one path and overwrite the last.
- A deeply nested Astro content config no longer exhausts the stack when Homepost checks a post against the site's schema.

## [0.1.0] - 2026-12-26

### Added

- Run it for yourself without Docker: with `DATABASE_URL` empty (outside production) the app keeps its data in an embedded Postgres (PGlite) in `HOMEPOST_DATA_DIR` and applies its migrations at start.
- Outside production, a missing `SESSION_SECRET` or `LOCAL_MASTER_KEY` is generated on first start and kept in `HOMEPOST_DATA_DIR/secrets.json` (mode 0600), so a local run needs no hand-made keys.
- Outside production with no GitHub App configured, every page sends you to `/setup/local`, which creates your own GitHub App in one click from a manifest and keeps its credentials in `HOMEPOST_DATA_DIR/github-app.json` (mode 0600). Only the App's owner can sign in unless `GITHUB_ALLOWED_LOGINS` says otherwise.
- Run it for yourself with `npm ci` and `npm start` on a fresh clone: it logs the address to open (`http://127.0.0.1:3000`) and the README walks through the rest. Outside production the server listens on `127.0.0.1` only unless `HOST` says otherwise.
- Sign in with GitHub by installing the Homepost GitHub App on the one repository that holds your blog; publishing uses short-lived tokens scoped to that repository.
- Hugo, Jekyll, Eleventy (Build Awesome), Hexo, Zola and Astro sites: setup detects the generator and pre-fills its conventions (folder, file names, TOML or YAML front matter, photo folder), and "Other Markdown site" works too, with [recipes](docs/other-sites.md) for the sites it suits.
- Astro sites are checked against their content schema (`src/content.config.ts`), and a publish that misses a key the site requires is stopped.
- A composer for short notes with an optional title, a character count per network, and optional title and tag suggestions from your own OpenRouter account and chosen model.
- Photos with alt text, placed where the body references them, stripped of metadata and committed with the note in one commit.
- Drafts, committed to the repository but not shared (Hugo and Zola `draft = true`, Jekyll and Hexo `published: false`, and Eleventy `draft: true` when the site leaves those pages out).
- Publishing settings on `/settings`: site generator, content folder, file name layout, front matter format and extra keys, post URL template, branch and photo folder.
- Sharing to Mastodon and Bluesky, with photos and a link back to the post, chosen per post with a checkbox for each network.
- Mastodon, Bluesky and OpenRouter tokens stored per user with envelope encryption (AES-256-GCM, data keys wrapped by Cloud KMS).
- A public landing page for signed-out visitors and a privacy page linked from every footer.
- An account page showing your connections, with disconnects and account deletion that revokes connections before deleting your data.

[Unreleased]: https://github.com/christosgkoros/homepost/compare/v0.1.4...HEAD
[0.1.4]: https://github.com/christosgkoros/homepost/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/christosgkoros/homepost/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/christosgkoros/homepost/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/christosgkoros/homepost/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/christosgkoros/homepost/releases/tag/v0.1.0
