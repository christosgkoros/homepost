const dotenv = require("dotenv");
dotenv.config();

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
  database_url: process.env.DATABASE_URL, //postgres://user:password@host:5432/db; sessions stay in memory without it
  production: process.env.NODE_ENV === "production",
  kms_key_name: process.env.KMS_KEY_NAME, //projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>
  local_master_key: process.env.LOCAL_MASTER_KEY, //32 bytes, base64; development and tests only
  //private ES256 JWK (JSON, with a kid) for Bluesky OAuth; Bluesky stays hidden without it
  bluesky_oauth_private_key: process.env.BLUESKY_OAUTH_PRIVATE_KEY || "",
  hugo_host: process.env.HUGO_HOST, //default post URL template: <HUGO_HOST>/notes/{yyyy}/{mm}/{dd}/{slug}/
  openai_token: process.env.OPENAI_TOKEN,
  ai_gateway_url: process.env.AI_GATEWAY_URL, //e.g. https://<team>.dp.fabricgateway.ai/openai/v1
  ai_gateway_key: process.env.AI_GATEWAY_KEY, //sent on the fg-api-key header
  openai_model: "gpt-6-luna",
  commit_sha: process.env.COMMIT_SHA || "", //the deployed commit, shown in the footer
};

module.exports = config;
