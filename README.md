# Homepost

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.svg">
    <img src="docs/images/hero-light.svg" width="560" alt="A phone shows a short note, “Finally fixed the squeaky gate. Two screws and a bit of oil.”, tagged home and diy, with a Publish button. A dashed line leads to the same note as a Markdown file in the repository yourname/blog, at content/2026/05/12/squeaky-gate-fixed.md, with its title and tags as front matter, and the line “Hugo · Jekyll · Eleventy · Astro” under it. Labelled “Your site rebuilds as usual”, dashed lines lead on to copies on Mastodon and Bluesky that link back to yourname.example.">
  </picture>
</p>

<p align="center"><strong>Post from your phone to your own blog, then to Mastodon and Bluesky.</strong></p>
<p align="center">Write a short note, and Homepost commits it to your site's repository and shares it with a link back. It works with Hugo, Jekyll, Eleventy (Build Awesome), Hexo, Zola and Astro, and with <a href="docs/other-sites.md">other Markdown sites</a>.</p>

<p align="center">
  <a href="https://homepost.site/#demo"><img src="docs/images/demo-storyboard.jpg" width="720" alt="Four frames from the demo video. Write a note: on a phone, the note “Finally fixed the squeaky gate. Two screws and a bit of oil.” is typed into Homepost's composer and tagged home and diy. It's a Markdown file in your repo: the note in yourname/blog at content/2026/05/12/squeaky-gate-fixed.md, with its title and tags as front matter. Your site rebuilds as usual: the post “Squeaky gate fixed” on yourname.example. Shared with a link back: copies on Mastodon and Bluesky that link to yourname.example."></a>
</p>

## How it works

| 1. Connect your blog                                               | 2. Write                                             | 3. Publish                                                                                                                                                                |
| ------------------------------------------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install the GitHub App on the one repository that holds your blog. | A short note, from any browser, your phone included. | The note is committed to your repository as a Markdown file, your site rebuilds the way it already does, and the post is shared on Mastodon and Bluesky with a link back. |

Notes can carry photos, which are committed with the note and attached to the Mastodon and Bluesky posts. Drafts are committed but not shared. By default notes go under `content/` as `{yyyy}/{mm}/{dd}/{slug}.md`, linked as `<HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/`, which are Hugo's conventions. Jekyll, Eleventy, Hexo, Zola and Astro have presets with their own, setup detects which one your repository uses, and all of it can be changed on `/settings`. For other generators, [`docs/other-sites.md`](docs/other-sites.md) has recipes for the ones that work as an "Other Markdown site" and lists the ones that don't yet.

## It's just a Markdown file

Your posts are plain files in your own repository, and they stay there if you stop using Homepost. With the default settings, the note above becomes `content/2026/05/12/squeaky-gate-fixed.md`:

```toml
+++
  title = "Squeaky gate fixed"
  date = "2026-05-12T09:30:00.000Z"
  tags = ["home","diy"]
  draft = false
+++
Finally fixed the squeaky gate. Two screws and a bit of oil.
```

## What it can access

| Service      | Access                                                                                                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub       | Writes only to the repository you choose, and only its file contents (read and write). Choosing "Only select repositories" when you install the App keeps it from reaching your other repositories at all. |
| Mastodon     | Post statuses and upload their photos (`write:statuses`, `write:media`). When you connect, it reads your account name to show which one.                                                                   |
| Bluesky      | Create posts and upload the photos in them, nothing else.                                                                                                                                                  |
| AI, optional | Title and tag suggestions go through your own OpenRouter account, which you connect if you want them.                                                                                                      |

Tokens are stored encrypted. [`SECURITY.md`](SECURITY.md) says what is stored, how it is protected and how to report a vulnerability.

## Run it for yourself

With the Node version in [`.nvmrc`](.nvmrc), in a clone of this repository:

```sh
npm ci
npm start
```

Then open http://127.0.0.1:3000 (the address `npm start` prints). No `.env`, database or keys are needed: the page walks you through the rest.

1. Create your own GitHub App in one click, install it on your blog's repository, and sign in with GitHub.
2. Choose your site's settings: the generator (detected from the repository), where notes go and how they are linked.
3. Optionally connect Mastodon, Bluesky and OpenRouter (for title and tag suggestions) on `/settings`.

Everything is kept in `.homepost-data/` in the clone: the database, the GitHub App's credentials and the keys that encrypt your tokens. Keep that folder private. The server listens on 127.0.0.1 only; [`docs/development.md`](docs/development.md#running-it-for-yourself) says how to change that and what it exposes, and [`docs/phone.md`](docs/phone.md) how to reach it from your phone. To start over, stop the server and delete `.homepost-data/`, then delete the GitHub App by hand on github.com (Settings > Developer settings > GitHub Apps), since Homepost can't do that for you.

To host Homepost for others, with your own Postgres, `.env` and Cloud Run, see [Hosting it for others](docs/development.md#hosting-it-for-others). Every environment variable, the scripts and the tests are in [`docs/development.md`](docs/development.md) too. Planned work is in the [open `task` issues](https://github.com/christosgkoros/homepost/issues?q=is%3Aissue+is%3Aopen+label%3Atask).

What changed in each release is in [`CHANGELOG.md`](CHANGELOG.md). To contribute, see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

[GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). If you run a modified version as a network service, the AGPL requires you to offer its source code to its users.
