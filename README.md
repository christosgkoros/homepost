# Hugo note taker

Write a short note, let AI suggest a title and tags, commit it to a Hugo blog's GitHub repo and share it on Mastodon.

See `CLAUDE.md` for the project's direction and conventions.

## Local setup

You need Node (the version in `.nvmrc`) and, for Postgres, Docker.

1. `npm install`
2. Copy `.env.example` to `.env` and fill it in. Every variable is read in `config.js`.
3. `npm start`, then open http://localhost:3000.

### Postgres (optional)

Without `DATABASE_URL` the app keeps sessions in memory, which is fine for a quick local run. To use Postgres, as production will:

1. `npm run db:up` starts Postgres 17 from `docker-compose.yml` on `localhost:5432` (user, password and database are all `notes`).
2. Set `DATABASE_URL=postgres://notes:notes@localhost:5432/notes` in `.env`.
3. `npm run db:migrate` applies the SQL files in `migrations/` that have not run yet, in name order. Applied migrations are recorded in the `schema_migrations` table.
4. `npm start`. Sessions are now stored in the `session` table (`connect-pg-simple`), so they survive restarts.

Add a schema change as a new file such as `migrations/002_add_something.sql`; never edit one that has already run.

Stop the database with `docker compose down` (add `-v` to delete its data).

## Environment variables for the database

| Variable            | Purpose                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`      | Postgres connection string. Sessions use Postgres when set, memory otherwise.                                           |
| `TEST_DATABASE_URL` | Postgres for the database tests. They create and drop their own schema. Without it those tests are skipped.             |
| `NODE_ENV`          | Set to `production` on Cloud Run so the session cookie is `Secure`. The cookie is always `httpOnly` and `SameSite=Lax`. |

## Checks

`npm run check` runs Prettier, ESLint and the Vitest tests. To include the database tests:

```sh
npm run db:up
TEST_DATABASE_URL=postgres://notes:notes@localhost:5432/notes npm test
```
