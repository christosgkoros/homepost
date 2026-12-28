const createError = require("http-errors");
const express = require("express");
const path = require("path");
const cookieParser = require("cookie-parser");
const { createRequestLogger } = require("./util/requestLog");

const indexRouter = require("./routes/index");
const { createAuthRouter } = require("./routes/auth");
const session = require("express-session");

const passport = require("passport");
const { configurePassport } = require("./auth/passport");
const config = require("./config");
const { createSessionStore, sessionOptions } = require("./auth/session");
const { getPool } = require("./db/pool");
const { checkSecretsConfig } = require("./util/secrets");
const { commitInfo } = require("./util/version");
const { csrfProtection } = require("./util/csrf");
const { multipartForm } = require("./util/multipart");
const { securityHeaders } = require("./util/securityHeaders");
const { videoStatic } = require("./util/demoVideo");

const commit = commitInfo(config.commit_sha);

// Refuse to start in production with the local (development) key wrapper
checkSecretsConfig(config);

const { createUsers } = require("./db/users");

const { createSettings } = require("./db/settings");
const { createGitHubApp } = require("./util/githubApp");
const { createSetupRouter } = require("./routes/setup");
const { createLocalSetupRouter } = require("./routes/localSetup");
const { createWebhookRouter } = require("./routes/webhooks");
const { createHealthRouter } = require("./routes/health");
const { createCrawlersRouter } = require("./routes/crawlers");
const { canonicalHost } = require("./util/canonicalHost");
const { createShareTargetRouter } = require("./routes/shareTarget");
const mastodonRouter = require("./routes/mastodon");
const { createMastodonStore } = require("./db/mastodon");
const { createMastodonClient } = require("./util/mastodon");
const openrouterRouter = require("./routes/openrouter");
const { createOpenRouterClient } = require("./util/openrouter");
const accountRouter = require("./routes/account");
const { createAccount } = require("./db/account");
const { createBlueskyStore } = require("./db/bluesky");
const { parsePrivateKey, loadKey, blueskyClientFactory } = require("./util/bluesky/oauth");
const { createBlueskyOAuthRouter } = require("./routes/blueskyOAuth");
const blueskyRouter = require("./routes/bluesky");

const users = createUsers(getPool(config.database_url));
configurePassport(passport, users);
const settings = createSettings(getPool(config.database_url));
//read on each call: /setup/local can create the App after start
const githubApp = createGitHubApp({
  credentials: () => ({ appId: config.github_app_id, privateKey: config.github_app_private_key }),
});

const mastodonStore = createMastodonStore(getPool(config.database_url));

// Bluesky's signing key, or null without one. A malformed key throws here, so the app doesn't
// start with it.
const blueskyJwk = parsePrivateKey(config.bluesky_oauth_private_key);
const blueskyKey = blueskyJwk ? loadKey(blueskyJwk) : null;
blueskyKey?.catch((err) => console.error(`Bluesky key failed to load: ${err.message}`));

const app = express();
app.locals.settings = settings; //used by routes/index.js
app.locals.githubApp = githubApp;
app.locals.mastodonStore = mastodonStore; //used by routes/index.js and routes/mastodon.js
app.locals.mastodonClient = createMastodonClient({ apps: mastodonStore });
app.locals.openrouterClient = createOpenRouterClient(); //used by routes/openrouter.js
app.locals.account = createAccount(getPool(config.database_url)); //used by routes/account.js
// blueskyClientFor(req.user.id, origin) builds a client bound to that user's stores. Without
// BLUESKY_OAUTH_PRIVATE_KEY it is null in production, which hides the Bluesky features; outside
// production it is the keyless loopback client, offered on 127.0.0.1 and [::1] only.
const blueskyStore = createBlueskyStore(getPool(config.database_url));
app.locals.blueskyStore = blueskyStore; //used by routes/index.js and routes/bluesky.js
app.locals.blueskyClientFor = blueskyClientFactory({
  key: blueskyKey,
  store: blueskyStore,
  production: config.production,
});
app.set("trust proxy", 1); //Cloud Run terminates TLS in front of the app
app.disable("x-powered-by"); //don't tell every client the framework

//CSP, frame protection and (in production) HSTS on every response, before any route answers
app.use(securityHeaders({ production: config.production }));

//in production, GETs on www or the *.run.app URL go to PUBLIC_URL (never POSTs or /health)
app.use(canonicalHost(config));

//the uptime check: before sessions and the request log, so no cookie, no log line, no database
app.use(createHealthRouter());

//robots.txt and sitemap.xml for search engines: no session
app.use(createCrawlersRouter({ config }));

//the service worker and the share POST it catches: before sessions, body parsers and the CSRF
//check, so a share POST that reaches the server has nothing parsed or stored
app.use(createShareTargetRouter());

//Bluesky client metadata and JWKS: public GETs fetched by authorization servers, so no session
app.use("/oauth/bluesky", createBlueskyOAuthRouter({ key: blueskyKey }));

//GitHub webhooks: no session, and the raw body for the signature check, so before any body parser
app.use("/webhooks", createWebhookRouter({ secret: config.github_app_webhook_secret, settings }));

//auth: sessions live in Postgres when DATABASE_URL is set, in memory otherwise
app.use(
  session(
    sessionOptions({
      secret: config.express_session_secret,
      store: createSessionStore(getPool(config.database_url)),
      production: app.get("env") === "production",
      publicUrl: config.public_url,
    }),
  ),
);
app.use(passport.initialize());
app.use(passport.session());
app.use((req, res, next) => {
  res.locals.user = req.user;
  res.locals.commit = commit;
  next();
});

// view engine setup
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "pug");

app.use(createRequestLogger({ production: config.production }));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use("/videos", videoStatic()); //the landing page's demo, linked with each file's hash
app.use(express.static(path.join(__dirname, "public")));
//outside production with no GitHub App, /setup/local creates one and every other page waits
app.use(createLocalSetupRouter({ config }));
app.post("/", multipartForm); //the composer's photos; before the CSRF check, which reads the body
app.use(csrfProtection); //after the body parsers, before every route (/webhooks is above, HMAC-checked)

app.use("/settings/mastodon", mastodonRouter);
app.use("/settings/openrouter", openrouterRouter);
app.use("/", blueskyRouter); //POST /settings/bluesky/connect and GET /oauth/bluesky/callback
app.use("/account", accountRouter);
app.use("/", indexRouter);
app.use("/auth", createAuthRouter({ config, users }));
app.use("/setup", createSetupRouter({ config, settings, githubApp }));

// catch 404 and forward to error handler
app.use(function (req, res, next) {
  next(createError(404));
});

// error handler
// eslint-disable-next-line no-unused-vars -- Express spots error handlers by their four parameters
app.use(function (err, req, res, next) {
  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get("env") === "development" ? err : {};
  res.locals.status = err.status || 500;

  // render the error page
  res.status(err.status || 500);
  res.render("error");
});

module.exports = app;
