const path = require("node:path");
const dotenv = require("dotenv");
//Vitest sets VITEST: the tests must not depend on the developer's own .env
if (!process.env.VITEST) dotenv.config();

const config = {
  github_app_id: process.env.GITHUB_APP_ID,
  //PEM; a one-line value with literal \n (as some secret stores need) works too
  github_app_private_key: (process.env.GITHUB_APP_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
  github_app_client_id: process.env.GITHUB_APP_CLIENT_ID,
  github_app_client_secret: process.env.GITHUB_APP_CLIENT_SECRET,
  github_app_slug: process.env.GITHUB_APP_SLUG, //the App's URL name, github.com/apps/<slug>
  github_app_webhook_secret: process.env.GITHUB_APP_WEBHOOK_SECRET, //webhooks get 401 without it
  //comma-separated GitHub logins allowed to sign in; empty lets anyone in
  github_allowed_logins: (process.env.GITHUB_ALLOWED_LOGINS || "")
    .split(",")
    .map((login) => login.trim().toLowerCase())
    .filter(Boolean),
  express_session_secret: process.env.SESSION_SECRET,
  //postgres://user:password@host:5432/db. Empty outside production: embedded Postgres in data_dir
  database_url: process.env.DATABASE_URL,
  production: process.env.NODE_ENV === "production",
  //the interface bin/www listens on: default 127.0.0.1 outside production, since the data folder
  //holds credentials, and every interface in production. 0.0.0.0 exposes it to your network.
  host:
    (process.env.HOST || "").trim() || (process.env.NODE_ENV === "production" ? "" : "127.0.0.1"),
  //the folder for the embedded Postgres (PGlite) used when DATABASE_URL is empty, outside production
  data_dir: path.resolve(process.env.HOMEPOST_DATA_DIR || path.join(__dirname, ".homepost-data")),
  kms_key_name: process.env.KMS_KEY_NAME, //projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>
  local_master_key: process.env.LOCAL_MASTER_KEY, //32 bytes, base64; development and tests only
  //private ES256 JWK (JSON, with a kid) for Bluesky OAuth; Bluesky stays hidden without it
  bluesky_oauth_private_key: process.env.BLUESKY_OAUTH_PRIVATE_KEY || "",
  hugo_host: process.env.HUGO_HOST, //default post URL template: <HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/
  commit_sha: process.env.COMMIT_SHA || "", //the deployed commit, shown in the footer
  //the service's public address, such as https://homepost.site, for absolute links (og:url)
  public_url: (process.env.PUBLIC_URL || "").trim().replace(/\/+$/, ""),
  //the address /terms and /privacy give for questions and abuse reports; empty links GitHub issues
  contact_email: (process.env.CONTACT_EMAIL || "").trim(),
};

//Outside production with no GITHUB_APP_ID, the App created at /setup/local (github-app.json in
//data_dir). Not under Vitest, so tests never read the developer's own App.
if (!process.env.VITEST) require("./util/localGitHubApp").applySavedApp(config);

module.exports = config;
