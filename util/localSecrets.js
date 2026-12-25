const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Running it for yourself: outside production, a missing SESSION_SECRET or LOCAL_MASTER_KEY
// (with no KMS_KEY_NAME) is generated on first start and kept in <data folder>/secrets.json
// (mode 0600), so later starts read the same values back. Environment values always win.
// Production never generates or reads this file.

const FILE_NAME = "secrets.json";
const KEY_BYTES = 32;

// The file's fields and how to make a fresh value for each
const FIELDS = {
  session_secret: () => crypto.randomBytes(KEY_BYTES).toString("base64url"),
  local_master_key: () => crypto.randomBytes(KEY_BYTES).toString("base64"),
};

const KEEP_IT =
  "Fix or restore it, or set SESSION_SECRET and LOCAL_MASTER_KEY yourself. Deleting it replaces " +
  "the keys, and secrets encrypted with the old LOCAL_MASTER_KEY can no longer be read.";

/** @param {string} file @param {string} problem */
function fileError(file, problem) {
  return new Error(`Local secrets file ${file} ${problem}. ${KEEP_IT}`);
}

// The stored values, or null when there is no file yet. Throws on anything else: never
// replace keys that may already encrypt data. Error messages never include the contents.
/** @param {string} file @returns {Record<string, string> | null} */
function readSecretsFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw fileError(file, `could not be read (${err.code || "unknown error"})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw fileError(file, "is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw fileError(file, "is not a JSON object");
  }
  for (const name of Object.keys(FIELDS)) {
    const value = parsed[name];
    if (value === undefined) continue;
    if (typeof value !== "string" || !value) throw fileError(file, `has an invalid ${name}`);
  }
  if (
    parsed.local_master_key !== undefined &&
    Buffer.from(parsed.local_master_key, "base64").length !== KEY_BYTES
  ) {
    throw fileError(file, "has a local_master_key that is not 32 bytes, base64 encoded");
  }
  return parsed;
}

// Writes the file with mode 0600 through a temporary file, so a crash never leaves half of it
/** @param {string} file @param {Record<string, string>} values */
function writeSecretsFile(file, values) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(values, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  try {
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

// Fills config.express_session_secret and config.local_master_key from the data folder when
// they are missing outside production. Call it before anything reads them (bin/www does).
/**
 * @param {{ production?: boolean, data_dir: string, express_session_secret?: string,
 *   local_master_key?: string, kms_key_name?: string }} config
 * @param {{ log?: (message: string) => void }} [options]
 */
function ensureLocalSecrets(config, { log = () => {} } = {}) {
  if (config.production) return;
  const needSession = !config.express_session_secret;
  const needMasterKey = !config.local_master_key && !config.kms_key_name;
  if (!needSession && !needMasterKey) return;

  const file = path.join(config.data_dir, FILE_NAME);
  const stored = readSecretsFile(file);
  const values = { ...stored };
  let created = false;
  for (const [name, generate] of Object.entries(FIELDS)) {
    if (values[name]) continue;
    values[name] = generate();
    created = true;
  }
  if (created) writeSecretsFile(file, values);

  if (needSession) config.express_session_secret = values.session_secret;
  if (needMasterKey) config.local_master_key = values.local_master_key;
  log(
    created
      ? `Created local secrets in ${file} (keep this file: it holds the key to your stored secrets)`
      : `Loaded local secrets from ${file}`,
  );
}

// writeSecretsFile also writes github-app.json (util/localGitHubApp.js)
module.exports = { ensureLocalSecrets, writeSecretsFile };
