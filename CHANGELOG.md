# Changelog

All notable changes to Homepost are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - TBD

### Added

- Sign in with GitHub by installing the Homepost GitHub App on the one repository that holds your blog; publishing uses short-lived tokens scoped to that repository.
- Hugo and Jekyll sites: setup detects the generator and pre-fills its conventions (folder, file names, TOML or YAML front matter, photo folder), and "Other" works too.
- A composer for short notes with an optional title, a character count per network, and optional title and tag suggestions from your own OpenRouter account and chosen model.
- Photos with alt text, placed where the body references them, stripped of metadata and committed with the note in one commit.
- Drafts, committed to the repository but not shared (Hugo `draft = true`, Jekyll `published: false`).
- Publishing settings on `/settings`: site generator, content folder, file name layout, front matter format and extra keys, post URL template, branch and photo folder.
- Sharing to Mastodon and Bluesky, with photos and a link back to the post, chosen per post with a checkbox for each network.
- Mastodon, Bluesky and OpenRouter tokens stored per user with envelope encryption (AES-256-GCM, data keys wrapped by Cloud KMS).
- A public landing page for signed-out visitors and a privacy page linked from every footer.
- An account page showing your connections, with disconnects and account deletion that revokes connections before deleting your data.

[Unreleased]: https://github.com/christosgkoros/homepost/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/christosgkoros/homepost/releases/tag/v0.1.0
