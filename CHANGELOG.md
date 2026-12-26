# Changelog

All notable changes to Homepost are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Run it for yourself without Docker: with `DATABASE_URL` empty (outside production) the app keeps its data in an embedded Postgres (PGlite) in `HOMEPOST_DATA_DIR` and applies its migrations at start.
- Outside production, a missing `SESSION_SECRET` or `LOCAL_MASTER_KEY` is generated on first start and kept in `HOMEPOST_DATA_DIR/secrets.json` (mode 0600), so a local run needs no hand-made keys.
- Outside production with no GitHub App configured, every page sends you to `/setup/local`, which creates your own GitHub App in one click from a manifest and keeps its credentials in `HOMEPOST_DATA_DIR/github-app.json` (mode 0600). Only the App's owner can sign in unless `GITHUB_ALLOWED_LOGINS` says otherwise.
- Run it for yourself with `npm ci` and `npm start` on a fresh clone: it logs the address to open (`http://127.0.0.1:3000`) and the README walks through the rest. Outside production the server listens on `127.0.0.1` only unless `HOST` says otherwise.

### Changed

- Releases build and deploy from the `Release` GitHub Actions workflow instead of a Cloud Build trigger, and each image gets a signed build provenance attestation that ties it to the tagged commit. SECURITY.md says how to verify one.
- The health check moved from `GET /healthz` to `GET /health`: Cloud Run answers `/healthz` itself, so it never reached the app. `/healthz` is gone.

## [0.1.0] - 2026-12-26

### Added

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

[Unreleased]: https://github.com/christosgkoros/homepost/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/christosgkoros/homepost/releases/tag/v0.1.0
