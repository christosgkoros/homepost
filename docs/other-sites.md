# Other Markdown sites

Homepost has presets for Hugo, Jekyll, Eleventy, Hexo and Zola. Some other generators work when you pick **Other Markdown site** on `/settings` and fill in the fields below. Others don't work yet, because they need something Homepost doesn't write. Both lists are below.

In Other mode:

- Notes are never saved as drafts, because Homepost offers drafts only on presets. A published note goes live as soon as your site rebuilds.
- An untitled note has no `title` key. Its file name comes from its first words and the time, such as `finally-fixed-the-squeaky-gate-093000.md`. Each recipe says what the site shows for it.
- With the **Page bundle** layout (`{slug}/index.md`), photos go next to `index.md` and the note links to them by file name. With any other layout, they go in the photo folder, in a folder for each day, and the link starts with the photo URL prefix.
- Leave **Branch** empty to use the repository's default branch. Set it when your site builds from a different branch.

Each recipe links the docs or official starter it follows. If your site has been changed from the starter, follow your site's files instead.

## Recipes

### Gatsby starter blog

Source: [gatsbyjs/gatsby-starter-blog](https://github.com/gatsbyjs/gatsby-starter-blog).

| Setting            | Value                                                          |
| ------------------ | -------------------------------------------------------------- |
| Content folder     | `content/blog`                                                 |
| File layout        | Page bundle, `{slug}/index.md`                                 |
| Front matter       | YAML                                                           |
| Photos             | Next to `index.md` (the photo folder and prefix are unused)    |
| Description        | `description` (optional: the starter falls back to an excerpt) |
| Extra front matter | None                                                           |
| Post URL           | `https://example.com/{slug}/`                                  |
| Branch             | The default branch                                             |

The starter doesn't show tags, so the `tags` key is ignored. Its post list shows an untitled note by its slug, and the post page has an empty heading, so give notes a title.

### Quartz

Source: [Quartz docs](https://quartz.jzhao.xyz/) and [jackyzha0/quartz](https://github.com/jackyzha0/quartz).

| Setting            | Value                                                                              |
| ------------------ | ---------------------------------------------------------------------------------- |
| Content folder     | `content`, or a folder inside it such as `content/notes`                           |
| File layout        | By date or Flat                                                                    |
| Front matter       | YAML                                                                               |
| Photos             | Photo folder `content/images`, URL prefix `/images`                                |
| Extra front matter | None                                                                               |
| Post URL           | `https://example.com/notes/{yyyy}/{mm}/{dd}/{slug}` for By date in `content/notes` |
| Branch             | The branch your site builds from, such as `v4` (or `v5`)                           |

A Quartz site is a copy of the Quartz repository, and its deploy workflow usually builds on pushes to Quartz's own branch, `v4` (or `v5` on newer copies), not `main`. Set **Branch** to that branch, or notes are committed where nothing builds them. Avoid the Page bundle layout: Quartz treats a folder's `index.md` as that folder's page. An untitled note is shown with its file name as the title. If your site is served from a subpath, such as `user.github.io/repo`, add the subpath to the photo URL prefix.

### Quarto

Source: [Creating a blog](https://quarto.org/docs/websites/website-blog.html) and [Publishing to GitHub Pages](https://quarto.org/docs/publishing/github-pages.html).

| Setting            | Value                                                       |
| ------------------ | ----------------------------------------------------------- |
| Content folder     | `posts`                                                     |
| File layout        | Page bundle, `{slug}/index.md`                              |
| Front matter       | YAML                                                        |
| Tags key           | `categories`                                                |
| Photos             | Next to `index.md` (the photo folder and prefix are unused) |
| Extra front matter | None                                                        |
| Post URL           | `https://example.com/posts/{slug}/`                         |
| Branch             | The branch with your `.qmd` sources, not `gh-pages`         |

Quarto renders `.md` files as well as `.qmd`, and the blog's listing page picks up every post in `posts`. Many Quarto sites are published with `quarto publish gh-pages`, which renders on your computer and pushes the output to a `gh-pages` branch, or commit the rendered `_site` or `docs` folder. On those sites a note pushed by Homepost doesn't show until you render and publish again. It shows on its own only when the site is rendered by CI, such as a GitHub Actions workflow that runs `quarto render`. The listing shows an untitled note without a title, so give notes a title.

### Lume

Source: [Lume docs](https://lume.land/docs/) and the [simple blog theme](https://github.com/lumeland/theme-simple-blog).

| Setting            | Value                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| Content folder     | `posts`, or wherever your site keeps posts                                               |
| File layout        | Page bundle, `{slug}/index.md`, or Flat                                                  |
| Front matter       | YAML                                                                                     |
| Photos             | Next to `index.md` with Page bundle                                                      |
| Extra front matter | Whatever your posts' `_data` file doesn't already set, such as `layout` and `type: post` |
| Post URL           | `https://example.com/posts/{slug}/`                                                      |
| Branch             | The default branch                                                                       |

Lume skips pages with `draft: true`, but Homepost never writes it in Other mode, so every note is published. Lume copies only the files your `_config.ts` tells it to, so make sure it copies `.jpg`, `.png` and `.webp` files (for example with `site.copy([".jpg", ".png", ".webp"])`) or photos are missing. Lists show an untitled note without a title, so give notes a title.

### Bridgetown

Source: [Posts](https://www.bridgetownrb.com/docs/posts) and [Permalinks](https://www.bridgetownrb.com/docs/content/permalinks).

| Setting            | Value                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------- |
| Content folder     | `src/_posts`                                                                                 |
| File layout        | Date-prefixed, `{yyyy}-{mm}-{dd}-{slug}.md`                                                  |
| Front matter       | YAML                                                                                         |
| Photos             | Photo folder `src/images`, URL prefix `/images`                                              |
| Extra front matter | `layout: post`                                                                               |
| Post URL           | `https://example.com/{yyyy}/{mm}/{dd}/{slug}/` with the default permalinks and no categories |
| Branch             | The default branch                                                                           |

Bridgetown needs the date at the start of a post's file name, as Jekyll does. Like Jekyll, it makes a title from the file name when a note has none, so give notes a title. If your site sets its own `permalink` style, write the post URL to match it.

## Doesn't work yet

- **Next.js starters**: each one reads its own front matter fields, and many read only `.mdx` files, which Homepost doesn't write.
- **Docusaurus**: it parses `.md` files as MDX, so a `<` or `{` in a note can break the build.
- **Pelican**: it reads its own `Key: value` metadata lines, not YAML or TOML front matter.
- **Nuxt Content**: collections check each file against a schema, which a note's fields may not match.
- **Middleman**: blog articles need a `.html.markdown` extension, and Homepost writes `.md` files.
- **VitePress**: it has no blog convention, so a note becomes a page that no list links to.

To ask for a preset, or for one of these to work, [open an issue](https://github.com/christosgkoros/homepost/issues).
