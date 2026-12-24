// Envelope encryption for per-user secrets (Mastodon token, AI key).
//
// Each user has a random 256-bit data key. It is stored only wrapped (encrypted) by a KeyWrapper:
// Cloud KMS in production, or a local master key in development and tests. Each secret is sealed
// with AES-256-GCM under the user's data key, with a fresh 12-byte IV, and with the user id and
// field name as additional authenticated data, so a value copied to another row or field fails
// to decrypt. A database dump alone therefore exposes nothing.
const crypto = require("node:crypto");

const CIPHER = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

// pg returns bigint ids as strings, so ids are always compared and bound as strings
function secretAad(userId, field) {
  return Buffer.from(JSON.stringify(["secret", String(userId), field]));
}

function dataKeyAad(userId, keyVersion) {
  return Buffer.from(JSON.stringify(["data-key", String(userId), keyVersion]));
}

function seal(key, plaintext, aad) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, ciphertext, tag: cipher.getAuthTag() };
}

// Throws if the ciphertext, IV, tag, key or AAD do not match what was sealed
function open(key, { iv, ciphertext, tag }, aad) {
  const decipher = crypto.createDecipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// KeyWrapper interface: { kind, wrap(dataKey, aad) -> Buffer, unwrap(wrapped, aad) -> Buffer }

// Wraps data keys with a 32-byte master key from LOCAL_MASTER_KEY. Development and tests only.
class LocalKeyWrapper {
  constructor(masterKeyBase64) {
    const key = Buffer.from(masterKeyBase64 || "", "base64");
    if (key.length !== KEY_BYTES) {
      throw new Error("LOCAL_MASTER_KEY must be 32 bytes, base64 encoded");
    }
    this.kind = "local";
    this.key = key;
  }

  async wrap(dataKey, aad) {
    const { iv, ciphertext, tag } = seal(this.key, dataKey, aad);
    return Buffer.concat([iv, tag, ciphertext]);
  }

  async unwrap(wrapped, aad) {
    const iv = wrapped.subarray(0, IV_BYTES);
    const tag = wrapped.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = wrapped.subarray(IV_BYTES + TAG_BYTES);
    return open(this.key, { iv, ciphertext, tag }, aad);
  }
}

// Wraps data keys with a Cloud KMS symmetric key (KMS_KEY_NAME, the full CryptoKey resource name)
class KmsKeyWrapper {
  constructor(keyName, client) {
    if (!keyName) throw new Error("KMS_KEY_NAME is not set");
    this.kind = "kms";
    this.keyName = keyName;
    this.client = client || new (require("@google-cloud/kms").KeyManagementServiceClient)();
  }

  async wrap(dataKey, aad) {
    const [result] = await this.client.encrypt({
      name: this.keyName,
      plaintext: dataKey,
      additionalAuthenticatedData: aad,
    });
    return Buffer.from(result.ciphertext);
  }

  async unwrap(wrapped, aad) {
    const [result] = await this.client.decrypt({
      name: this.keyName,
      ciphertext: wrapped,
      additionalAuthenticatedData: aad,
    });
    return Buffer.from(result.plaintext);
  }
}

// Throws when the configuration must not run: the local wrapper in production
function checkSecretsConfig({ kms_key_name, local_master_key, production }) {
  if (production && !kms_key_name && local_master_key) {
    throw new Error("LOCAL_MASTER_KEY must not be used in production; set KMS_KEY_NAME instead");
  }
}

// The KeyWrapper the config asks for (KMS wins over local), or null when neither is configured
/**
 * @param {object} config
 * @param {{ kmsClient?: object }} [options]
 */
function keyWrapperFromConfig(config, { kmsClient } = {}) {
  checkSecretsConfig(config);
  if (config.kms_key_name) return new KmsKeyWrapper(config.kms_key_name, kmsClient);
  if (config.local_master_key) return new LocalKeyWrapper(config.local_master_key);
  return null;
}

// Stores wrapped data keys in the user_keys table
function pgKeyStore(pool) {
  return {
    async currentKey(userId) {
      const { rows } = await pool.query(
        "SELECT key_version, wrapped_key FROM user_keys WHERE user_id = $1 ORDER BY key_version DESC LIMIT 1",
        [String(userId)],
      );
      return rows[0] || null;
    },
    async getKey(userId, keyVersion) {
      const { rows } = await pool.query(
        "SELECT key_version, wrapped_key FROM user_keys WHERE user_id = $1 AND key_version = $2",
        [String(userId), keyVersion],
      );
      return rows[0] || null;
    },
    // Returns the stored row; if another request created this version first, that one wins
    async addKey(userId, keyVersion, wrappedKey) {
      const { rows } = await pool.query(
        `INSERT INTO user_keys (user_id, key_version, wrapped_key) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, key_version) DO NOTHING
         RETURNING key_version, wrapped_key`,
        [String(userId), keyVersion, wrappedKey],
      );
      return rows[0] || this.getKey(userId, keyVersion);
    },
  };
}

function createSecrets({ keyWrapper, keyStore }) {
  async function unwrap(userId, row) {
    return keyWrapper.unwrap(row.wrapped_key, dataKeyAad(userId, row.key_version));
  }

  // The user's current data key, creating version 1 on first use
  async function currentDataKey(userId) {
    let row = await keyStore.currentKey(userId);
    if (!row) {
      const fresh = crypto.randomBytes(KEY_BYTES);
      const wrapped = await keyWrapper.wrap(fresh, dataKeyAad(userId, 1));
      fresh.fill(0);
      row = await keyStore.addKey(userId, 1, wrapped);
    }
    return { keyVersion: row.key_version, key: await unwrap(userId, row) };
  }

  // Returns the record to store in the secrets table: { iv, ciphertext, tag, key_version }
  async function encryptSecret(userId, field, plaintext) {
    if (typeof plaintext !== "string") throw new TypeError("plaintext must be a string");
    if (!field) throw new TypeError("field is required");
    const { keyVersion, key } = await currentDataKey(userId);
    try {
      const sealed = seal(key, Buffer.from(plaintext, "utf8"), secretAad(userId, field));
      return { ...sealed, key_version: keyVersion };
    } finally {
      key.fill(0);
    }
  }

  // Returns the plaintext, or throws if the record was tampered with or belongs elsewhere
  async function decryptSecret(userId, field, record) {
    const row = await keyStore.getKey(userId, record.key_version);
    if (!row) throw new Error("Could not decrypt secret: data key not found");
    let key;
    try {
      key = await unwrap(userId, row);
      return open(key, record, secretAad(userId, field)).toString("utf8");
    } catch (err) {
      // Never pass on details that could hint at the key or plaintext
      throw new Error("Could not decrypt secret", { cause: err });
    } finally {
      key?.fill(0);
    }
  }

  return { encryptSecret, decryptSecret };
}

// The app-wide instance, built from config and the shared pool on first use
let defaultSecrets;
function getDefaultSecrets() {
  if (!defaultSecrets) {
    const config = require("../config");
    const { getPool } = require("../db/pool");
    const keyWrapper = keyWrapperFromConfig(config);
    const pool = getPool(config.database_url);
    if (!keyWrapper || !pool) {
      throw new Error("Secrets need DATABASE_URL and KMS_KEY_NAME (or LOCAL_MASTER_KEY)");
    }
    defaultSecrets = createSecrets({ keyWrapper, keyStore: pgKeyStore(pool) });
  }
  return defaultSecrets;
}

module.exports = {
  encryptSecret: (userId, field, plaintext) =>
    getDefaultSecrets().encryptSecret(userId, field, plaintext),
  decryptSecret: (userId, field, record) =>
    getDefaultSecrets().decryptSecret(userId, field, record),
  createSecrets,
  pgKeyStore,
  keyWrapperFromConfig,
  checkSecretsConfig,
  LocalKeyWrapper,
  KmsKeyWrapper,
};
