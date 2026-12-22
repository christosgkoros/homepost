# Hugo note taker

Write a short note, let AI suggest a title and tags, commit it to a [Hugo](https://gohugo.io/) blog's GitHub repository and share it on Mastodon.

You sign in with Google, type a note in the composer and either ask for suggestions or publish. Publishing writes a Markdown file with TOML front matter under `content/notes/` in your blog repository as a single commit, then posts the note and its link to your Mastodon account.

Today the app is single-user: one Google account may sign in, and the blog repository, Mastodon account and AI key all come from environment variables.

## Run it locally

You need the Node version in [`.nvmrc`](.nvmrc) and npm.

1. Install dependencies:

   ```sh
   npm ci
   ```

2. Copy the example environment file and fill it in:

   ```sh
   cp .env.example .env
   ```

   [`.env.example`](.env.example) lists the variables that [`config.js`](config.js) reads: the GitHub token and blog repository, the Google OAuth client and the one email address allowed to sign in, the session secret, your Hugo site's host, the Mastodon host and token, and the AI key. Never commit `.env`.

3. Start the dev server:

   ```sh
   npm start
   ```

   Then open http://localhost:3000.

## Scripts

| Command              | What it does                                    |
| -------------------- | ----------------------------------------------- |
| `npm start`          | Dev server with reload (http://localhost:3000)  |
| `npm run check`      | Formatting check, lint and tests (run this one) |
| `npm test`           | Tests with Vitest                               |
| `npm run test:watch` | Tests in watch mode                             |
| `npm run lint`       | ESLint                                          |
| `npm run format`     | Format everything with Prettier                 |

A production image builds from the [`Dockerfile`](Dockerfile) with `docker build .`.

## Roadmap

The app is becoming a free, open-source, managed hosted service that anyone can use:

- **GitHub App sign-in**: install the app on one Hugo repository only. Publishing uses short-lived installation tokens scoped to that repository, and no GitHub tokens are stored.
- **Mastodon OAuth**: connect your account on any instance, asking only for the `write:statuses` scope.
- **Bring your own AI key (optional)**: point suggestions at any OpenAI-compatible base URL, model and key.
- **Encrypted secrets**: per-user secrets are stored with envelope encryption (AES-256-GCM, with a per-user data key wrapped by Cloud KMS).

The work is tracked in the [open `task` issues](https://github.com/christosgkoros/hugo-note-taker/issues?q=is%3Aissue+is%3Aopen+label%3Atask).

## License

[GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). If you run a modified version as a network service, the AGPL requires you to offer its source code to its users.
