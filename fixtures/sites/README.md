# Fixture sites

These are the smallest sites that `scripts/fixture-build.mjs` builds from the notes Homepost writes, one for each generator that has no public starter worth pinning. The generator's own version is pinned in `.github/workflows/fixture-build.yml`, and Jekyll's in `jekyll/Gemfile`. Eleventy, Hexo and Astro use their official starters at a pinned commit, listed in the script's `STARTERS`.

Keep them minimal: each is only what its generator needs to render a post, a list and the tags.
