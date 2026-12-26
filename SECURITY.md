# Security

This service gets write access to your blog repository and can post to your accounts. This page says exactly what it stores, how that is protected, and how to report a problem. Every mechanism below links to the code that implements it.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Don't open a public issue for a security problem.

## What is stored where

Everything lives in one Postgres database. The schema is in [`migrations/`](migrations/).

| Table                    | What it holds                                                                                                                                                                                                                                       | Code                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `users`                  | Your GitHub user id, login, display name and avatar URL, refreshed at each sign-in.                                                                                                                                                                 | [`db/users.js`](db/users.js)                                                 |
| `settings`               | Your chosen repository (its id and full name) and GitHub App installation id; your content folder, front matter format, post URL template, branch, draft mode and whether your Eleventy site leaves out drafts; your AI model and blog description. | [`db/settings.js`](db/settings.js)                                           |
| `session`                | Sign-in sessions ([`connect-pg-simple`](auth/session.js)): your internal user id and, while you are signing in or connecting Mastodon, the one-time OAuth state. The session cookie is `httpOnly`, `SameSite=Lax` and `Secure` in production.       | [`auth/session.js`](auth/session.js), [`auth/passport.js`](auth/passport.js) |
| `mastodon_apps`          | The service's own OAuth app on each Mastodon instance: client id and **client secret, stored in plaintext** by owner decision. It belongs to the service, not to you, and gives no access to any account on its own.                                | [`db/mastodon.js`](db/mastodon.js)                                           |
| `mastodon_connections`   | Which instance and account handle you connected, and when.                                                                                                                                                                                          | [`db/mastodon.js`](db/mastodon.js)                                           |
| `bluesky_oauth_states`   | While you connect Bluesky: the pending authorization (PKCE verifier and DPoP private key), **encrypted** under your data key and deleted after 10 minutes or once used.                                                                             | [`db/bluesky.js`](db/bluesky.js)                                             |
| `bluesky_connections`    | Your Bluesky DID, handle, PDS and authorization server, and the OAuth session (DPoP private key, access and refresh tokens), **encrypted** under your data key.                                                                                     | [`db/bluesky.js`](db/bluesky.js)                                             |
| `user_keys`              | Your data key, only ever stored wrapped (encrypted) by Cloud KMS. See below.                                                                                                                                                                        | [`util/secrets.js`](util/secrets.js)                                         |
| `secrets`                | Your encrypted tokens: the Mastodon access token (field `mastodon_token`) and the OpenRouter key (field `openrouter_key`).                                                                                                                          | [`db/mastodon.js`](db/mastodon.js), [`db/settings.js`](db/settings.js)       |
| `suspended_github_users` | Only for accounts the operator suspended: the GitHub user id and login, the reason and when. It has no foreign key to `users`, so it is **kept after the account is deleted** and the suspension still holds.                                       | [`db/users.js`](db/users.js), [`routes/auth.js`](routes/auth.js)             |

**Notes themselves are not stored.** The text you write goes straight into a commit in your repository ([`util/hugo.js`](util/hugo.js), [`util/github.js`](util/github.js)) and, if you connected Mastodon, into a post there ([`util/social.js`](util/social.js)). The service keeps no copy.

## Envelope encryption

Tokens in the `secrets` table are encrypted with envelope encryption ([`util/secrets.js`](util/secrets.js)):

- Each user has their own random 256-bit data key. It is stored only wrapped by a Cloud KMS key (`KMS_KEY_NAME`). The app refuses to start in production with the development-only local key instead.
- Each secret is sealed with **AES-256-GCM** under your data key, with a fresh 12-byte IV.
- Your **user id and the field name are the additional authenticated data (AAD)**, so a value copied to another user's row or another field fails to decrypt. The wrapped data key is bound to your user id the same way.
- Secrets are decrypted only when they are needed: the OpenRouter key when you ask for suggestions, the Mastodon token when a note is posted or you disconnect.

The Bluesky tables are sealed the same way, with the state key or the DID in the field name (`bluesky_state:<key>`, `bluesky_session:<did>`), so a value moved to another row fails to decrypt too.

A copy of the database on its own exposes none of the tokens.

**Honesty about the operator:** this is not end-to-end encryption. Someone with access to both the database and the KMS key, such as the operator of the service, could decrypt the secrets. The design protects against a leaked database, not against the people who run it.

## GitHub

- You sign in through a GitHub App. The token GitHub returns at sign-in is used once to read your profile and then dropped; it is never put in the session, the database or the logs ([`routes/auth.js`](routes/auth.js)).
- **No GitHub token is stored.** To publish, the service signs a short-lived JWT with the App's private key and trades it for an installation token that is limited to the one repository you chose and to `contents: write` ([`util/githubApp.js`](util/githubApp.js)). GitHub expires these tokens after an hour. Each one is cached in the server's memory, per installation and repository, and reused for later publishes until 5 minutes before it expires; it is never written to the database or the logs, and it is gone when the server restarts.
- The App's permissions are **contents read and write, and metadata read**, and it writes only to the repository you choose. You choose which repositories the App can see when you install it, and can remove it at any time at https://github.com/settings/installations. Choose **Only select repositories** and pick your blog: then GitHub itself keeps the App from reaching your other repositories. With **All repositories**, publish tokens are still limited to the one you chose, but anyone holding the App's private key (the operator, or someone who compromised the server) could mint a token for any of them, so `/setup` and `/settings` suggest changing it ([`routes/setup.js`](routes/setup.js)).

## Mastodon

- Connecting uses OAuth on your instance and asks for the **`write:statuses` and `write:media` scopes**, plus **`profile`** on instances that support it (Mastodon 4.3+) ([`util/mastodon.js`](util/mastodon.js), [`routes/mastodon.js`](routes/mastodon.js)). The service can post statuses, upload the photos attached to them, and read your own profile, to show which account is connected; it can't read your timeline, messages or followers. On older instances it asks for `write:statuses write:media` only and shows the instance instead of your handle. Connections made before photos were shared keep `write:statuses` and post text only until you reconnect.
- **Photo uploads** go through the same SSRF guard to `POST /api/v2/media`, within the instance's size limits and a time limit; a failed upload shares the text without photos ([`util/social.js`](util/social.js)).
- **Disconnecting revokes the token** at your instance, then deletes it and the connection. Revoking is best effort: if the instance can't be reached, the token is still deleted here ([`routes/mastodon.js`](routes/mastodon.js), [`db/mastodon.js`](db/mastodon.js)).

## AI suggestions

- AI suggestions go through OpenRouter, at a fixed URL ([`util/ai.js`](util/ai.js)), and only for users who connected their own OpenRouter account on `/settings`. There is no shared operator key: without your own key the composer has no AI. Your OpenRouter key is stored only encrypted, as described above ([`db/settings.js`](db/settings.js)).
- **Your note goes to OpenRouter and the model you chose only when you ask for suggestions.** Publishing a note with a title and tags you typed yourself sends nothing to any AI provider ([`routes/index.js`](routes/index.js)).

## Bluesky

- Connecting uses atproto OAuth (pushed authorization requests, PKCE S256 and DPoP-bound tokens) and asks for the **post-only scope `atproto repo:app.bsky.feed.post?action=create blob:image/*`**: the service can create posts and upload the images they embed, and nothing else. A grant without `blob:image/*` (a connection made before photos were shared) is still accepted; its posts go out without photos. It never asks for `transition:generic`, which would grant full account access ([`util/bluesky/client.js`](util/bluesky/client.js), [`routes/bluesky.js`](routes/bluesky.js)).
- After the callback the service checks the scope that was actually granted. Anything broader than post-only, or a different account than the handle you entered, is signed out again (revoked) instead of being kept.
- Expired access tokens are refreshed with the stored refresh token, under a database lock so two instances never refresh the same session at once. If the refresh is refused because you revoked the grant, the connection is deleted ([`util/bluesky/session.js`](util/bluesky/session.js)).
- **Disconnecting revokes the token** at your authorization server, then deletes the stored session and the connection. Revoking is best effort: if the server can't be reached, the session is still deleted here ([`util/bluesky/session.js`](util/bluesky/session.js), [`db/bluesky.js`](db/bluesky.js)). Deleting your account does the same.

## Calls to hosts you supply

Mastodon instances and Bluesky servers (handles, DID documents, PDSes and authorization servers) are chosen by users, so every server-side request to them goes through [`util/safeFetch.js`](util/safeFetch.js), which guards against server-side request forgery:

- `https:` only, and no credentials in the URL
- the host is resolved once and every address must be public: loopback, private, link-local (including cloud metadata at 169.254.169.254), carrier-grade NAT, multicast, reserved, documentation, and IPv4-mapped or tunnelled IPv6 addresses are refused
- the connection is pinned to the checked address, so a second DNS answer can't redirect it (DNS rebinding), while TLS still verifies the certificate for the hostname
- redirects are refused, not followed
- each request has a timeout (10 seconds) and the response body a size cap (1 MB)

## Logs

There are two kinds of logs, both kept for 30 days in the default log bucket of the hosting Google Cloud project, readable only by the operator, and then deleted:

- **The app's own log** has one line per request: the method, the path **without the query string**, the status and the response time ([`util/requestLog.js`](util/requestLog.js), tested in [`util/requestLog.test.js`](util/requestLog.test.js)), plus short error messages, such as a failed post to a network. It has no IP address, user agent, referrer or cookies, and never tokens, keys or note text.
- **The platform's request log** is written by Cloud Run, not by the app: the address the request came from, the full URL, the user agent and the status. OAuth callbacks carry a one-time code (and the OAuth state) in the URL, so those are in this log. A code can't be used again once it has been exchanged.

## Build provenance

A release tag `v*` runs the [`Release`](.github/workflows/release.yml) workflow on GitHub Actions. It builds this repository's [`Dockerfile`](Dockerfile) at the tagged commit, pushes the image to Artifact Registry, records [build provenance](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations) for the image's digest, and deploys that exact image, by digest, to Cloud Run. The provenance is a signed statement, made by GitHub's signing service rather than by the operator, that names the repository, the workflow, the tag and the commit the image was built from. The site footer links the commit that's running, from `COMMIT_SHA` ([`util/version.js`](util/version.js), [`config.js`](config.js)), which the workflow sets at deploy.

The workflow holds no Google Cloud key. Google Cloud trusts it through Workload Identity Federation, and only for tokens issued to this repository's `Release` workflow on a `v*` tag. The service account it acts as can push to the image repository, deploy the one Cloud Run service and run it as its runtime account, and nothing else.

Every release's attestation is listed at [github.com/christosgkoros/homepost/attestations](https://github.com/christosgkoros/homepost/attestations), and the release run's summary gives the image digest. To check an image, with access to its registry:

```sh
gh attestation verify oci://europe-west8-docker.pkg.dev/trusty-axe-401008/cloud-run-source-deploy/homepost/homepost@sha256:<digest> \
  --repo christosgkoros/homepost
```

Without registry access, look the digest up: `gh api repos/christosgkoros/homepost/attestations/sha256:<digest>` returns the signed statement for it.

## Deleting your account

The delete action on `/account` ([`routes/account.js`](routes/account.js), [`views/account-delete.pug`](views/account-delete.pug)) does this, in order:

1. **Revokes your Mastodon token** at your instance. This is best effort: if the instance can't be reached, the failure is logged and the deletion goes ahead ([`routes/mastodon.js`](routes/mastodon.js)).
2. **Revokes your Bluesky session** at your authorization server, also best effort, and deletes the stored session and connection ([`util/bluesky/session.js`](util/bluesky/session.js)).
3. **Leaves your OpenRouter key unrevoked.** OpenRouter's key-management API needs a provisioning key, so an app can't revoke the key it was given. The key is deleted here with your other secrets; revoke it yourself on OpenRouter.
4. **Deletes your sessions and your `users` row** in one transaction ([`db/account.js`](db/account.js)). Your settings, Mastodon and Bluesky connections, pending Bluesky sign-ins, data key and encrypted secrets go with it: every one of those tables references `users` with `ON DELETE CASCADE` ([`migrations/`](migrations/), checked in [`db/account.test.js`](db/account.test.js)). The `mastodon_apps` rows aren't yours and stay.

A suspended account's row in `suspended_github_users` (GitHub user id, login, reason) is not deleted with it, so a suspended person can't lift the suspension by deleting their account and signing in again.

## Suspended accounts

The operator can suspend a GitHub account by adding its user id to `suspended_github_users` with SQL; nothing in the app adds or removes suspensions. A suspended account is turned away at sign-in before its `users` row is created or refreshed ([`routes/auth.js`](routes/auth.js)), and an existing session ends on its next request, because loading the signed-in user skips suspended accounts in the same query ([`db/users.js`](db/users.js), [`auth/passport.js`](auth/passport.js)).

The service never uninstalls the GitHub App for you: you do that at https://github.com/settings/installations.

What deletion can't reach:

- **Logs** from before the deletion, which are deleted after 30 days (see [Logs](#logs)).
- **The database host's point-in-time restore history**, which keeps deleted rows for a limited time so the database can be recovered after a failure. The window is confirmed in #244.
