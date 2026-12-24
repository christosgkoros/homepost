# Contributing to Homepost

Thanks for wanting to help. Bug fixes, small improvements, clearer docs and tests are all welcome.

## Ask first for anything big

For a new feature, a new network or site generator, or a change to how Homepost stores data or talks to other services, open a thread in [Discussions](https://github.com/christosgkoros/homepost/discussions) before you write code. That way we can agree on the approach before you spend time on it.

Much of the work here is done from `task` issues by an agent and reviewed by the owner, which is why issues are written as acceptance criteria with an "Out of scope" section.

## Run it

[`docs/development.md`](docs/development.md) covers setup, Postgres, every environment variable, the scripts and the database tests.

## Make a change

1. Branch from `main` with a name like `feat/…`, `fix/…` or `chore/…`.
2. Keep it to one change per pull request. Small PRs get reviewed faster.
3. Add tests with every change: new behaviour gets a test, and a bug fix gets a test that failed before the fix.
4. Run `npm run check` (tests, lint and formatting) and make sure it passes.
5. Open the pull request and fill in the [template](.github/pull_request_template.md): what changed, why, and how you verified it.

## Security

Please don't report vulnerabilities in public issues. [`SECURITY.md`](SECURITY.md) says how to report them privately.

## License

Homepost is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). By contributing, you agree that your contributions are licensed under the same terms.
