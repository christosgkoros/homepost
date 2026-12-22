import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import pg from "pg";
import {
  createSecrets,
  pgKeyStore,
  keyWrapperFromConfig,
  checkSecretsConfig,
  LocalKeyWrapper,
  KmsKeyWrapper,
} from "./secrets.js";
import { migrate } from "../db/migrate.js";

const masterKey = crypto.randomBytes(32).toString("base64");

// The user_keys table, in memory
function memoryKeyStore() {
  const rows = new Map();
  return {
    rows,
    async currentKey(userId) {
      const mine = [...rows.values()].filter((row) => row.user_id === String(userId));
      return mine.sort((a, b) => b.key_version - a.key_version)[0] || null;
    },
    async getKey(userId, keyVersion) {
      return rows.get(`${userId}:${keyVersion}`) || null;
    },
    async addKey(userId, keyVersion, wrappedKey) {
      const id = `${userId}:${keyVersion}`;
      if (!rows.has(id)) {
        rows.set(id, { user_id: String(userId), key_version: keyVersion, wrapped_key: wrappedKey });
      }
      return rows.get(id);
    },
  };
}

function setup() {
  const keyStore = memoryKeyStore();
  const keyWrapper = new LocalKeyWrapper(masterKey);
  return { keyStore, keyWrapper, ...createSecrets({ keyWrapper, keyStore }) };
}

function flipFirstByte(buffer) {
  const copy = Buffer.from(buffer);
  copy[0] ^= 1;
  return copy;
}

describe("encryptSecret and decryptSecret", () => {
  it("round-trips a value", async () => {
    const { encryptSecret, decryptSecret } = setup();
    const record = await encryptSecret(1, "mastodon_token", "s3cret-tökén");
    expect(record.iv).toHaveLength(12);
    expect(record.tag).toHaveLength(16);
    expect(record.key_version).toBe(1);
    expect(record.ciphertext.toString("utf8")).not.toContain("s3cret");
    expect(await decryptSecret(1, "mastodon_token", record)).toBe("s3cret-tökén");
  });

  it("treats numeric and string user ids (pg bigints) the same", async () => {
    const { encryptSecret, decryptSecret } = setup();
    const record = await encryptSecret(7, "ai_key", "value");
    expect(await decryptSecret("7", "ai_key", record)).toBe("value");
  });

  it("creates one data key per user and reuses it", async () => {
    const { keyStore, encryptSecret } = setup();
    await encryptSecret(1, "a", "x");
    await encryptSecret(1, "b", "y");
    await encryptSecret(2, "a", "z");
    expect([...keyStore.rows.keys()].sort()).toEqual(["1:1", "2:1"]);
    const wrapped = keyStore.rows.get("1:1").wrapped_key;
    expect(wrapped).toHaveLength(12 + 16 + 32);
  });

  it("gives two encryptions of the same value different IVs and ciphertexts", async () => {
    const { encryptSecret } = setup();
    const a = await encryptSecret(1, "ai_key", "same value");
    const b = await encryptSecret(1, "ai_key", "same value");
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it.each(["ciphertext", "iv", "tag"])("fails when the %s is tampered with", async (part) => {
    const { encryptSecret, decryptSecret } = setup();
    const record = await encryptSecret(1, "ai_key", "value");
    const tampered = { ...record, [part]: flipFirstByte(record[part]) };
    await expect(decryptSecret(1, "ai_key", tampered)).rejects.toThrow("Could not decrypt secret");
  });

  it("fails when the value is moved to another user who has a data key", async () => {
    const { encryptSecret, decryptSecret } = setup();
    const record = await encryptSecret(1, "ai_key", "value");
    await encryptSecret(2, "ai_key", "theirs");
    await expect(decryptSecret(2, "ai_key", record)).rejects.toThrow("Could not decrypt secret");
  });

  it("fails when the value is moved to a user without a data key", async () => {
    const { encryptSecret, decryptSecret } = setup();
    const record = await encryptSecret(1, "ai_key", "value");
    await expect(decryptSecret(3, "ai_key", record)).rejects.toThrow("Could not decrypt secret");
  });

  it("fails when the value is moved to another field", async () => {
    const { encryptSecret, decryptSecret } = setup();
    const record = await encryptSecret(1, "ai_key", "value");
    await expect(decryptSecret(1, "mastodon_token", record)).rejects.toThrow(
      "Could not decrypt secret",
    );
  });

  it("fails when a wrapped data key is moved to another user", async () => {
    const { keyStore, encryptSecret, decryptSecret } = setup();
    const record = await encryptSecret(1, "ai_key", "value");
    keyStore.rows.set("2:1", { ...keyStore.rows.get("1:1"), user_id: "2" });
    await expect(decryptSecret(2, "ai_key", record)).rejects.toThrow("Could not decrypt secret");
  });

  it("fails under a different master key", async () => {
    const { keyStore, encryptSecret } = setup();
    const record = await encryptSecret(1, "ai_key", "value");
    const other = new LocalKeyWrapper(crypto.randomBytes(32).toString("base64"));
    const { decryptSecret } = createSecrets({ keyWrapper: other, keyStore });
    await expect(decryptSecret(1, "ai_key", record)).rejects.toThrow("Could not decrypt secret");
  });

  it("rejects non-string plaintexts and empty fields", async () => {
    const { encryptSecret } = setup();
    await expect(encryptSecret(1, "ai_key", 42)).rejects.toThrow(TypeError);
    await expect(encryptSecret(1, "", "value")).rejects.toThrow(TypeError);
  });
});

describe("LocalKeyWrapper", () => {
  it("needs a 32-byte base64 master key", () => {
    expect(() => new LocalKeyWrapper("")).toThrow("32 bytes");
    expect(() => new LocalKeyWrapper(crypto.randomBytes(16).toString("base64"))).toThrow(
      "32 bytes",
    );
  });
});

describe("KmsKeyWrapper", () => {
  const keyName = "projects/p/locations/global/keyRings/r/cryptoKeys/k";

  it("wraps and unwraps through KMS with the AAD, and round-trips secrets", async () => {
    // Stands in for KMS: reverses the bytes, after checking the request
    const client = {
      encrypt: vi.fn(async ({ plaintext }) => [{ ciphertext: Buffer.from(plaintext).reverse() }]),
      decrypt: vi.fn(async ({ ciphertext }) => [{ plaintext: Buffer.from(ciphertext).reverse() }]),
    };
    const keyWrapper = new KmsKeyWrapper(keyName, client);
    const { encryptSecret, decryptSecret } = createSecrets({
      keyWrapper,
      keyStore: memoryKeyStore(),
    });

    const record = await encryptSecret(5, "ai_key", "value");
    expect(await decryptSecret(5, "ai_key", record)).toBe("value");

    const [encryptRequest] = client.encrypt.mock.calls[0];
    expect(encryptRequest.name).toBe(keyName);
    expect(encryptRequest.additionalAuthenticatedData.toString()).toContain('"5"');
    const [decryptRequest] = client.decrypt.mock.calls[0];
    expect(decryptRequest.name).toBe(keyName);
    expect(decryptRequest.additionalAuthenticatedData).toEqual(
      encryptRequest.additionalAuthenticatedData,
    );
  });
});

describe("keyWrapperFromConfig", () => {
  it("uses KMS when KMS_KEY_NAME is set, even alongside a local key", () => {
    const wrapper = keyWrapperFromConfig(
      { kms_key_name: "projects/p/k", local_master_key: masterKey, production: true },
      { kmsClient: {} },
    );
    expect(wrapper.kind).toBe("kms");
  });

  it("uses the local wrapper outside production", () => {
    expect(keyWrapperFromConfig({ local_master_key: masterKey }).kind).toBe("local");
  });

  it("returns null when nothing is configured, so the single-user setup keeps working", () => {
    expect(keyWrapperFromConfig({ production: true })).toBeNull();
  });

  it("refuses the local wrapper in production", () => {
    const config = { local_master_key: masterKey, production: true };
    expect(() => checkSecretsConfig(config)).toThrow("must not be used in production");
    expect(() => keyWrapperFromConfig(config)).toThrow("must not be used in production");
  });
});

// Runs against a real Postgres when TEST_DATABASE_URL is set, in a throwaway schema
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("secrets (against Postgres)", () => {
  const schema = `test_secrets_${process.pid}_${Date.now()}`;
  let admin;
  let pool;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    const client = await pool.connect();
    try {
      await migrate(client);
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it("stores data keys in user_keys and records in secrets, and decrypts them back", async () => {
    const {
      rows: [user],
    } = await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES (1, 'octocat') RETURNING id",
    );
    const keyStore = pgKeyStore(pool);
    const { encryptSecret, decryptSecret } = createSecrets({
      keyWrapper: new LocalKeyWrapper(masterKey),
      keyStore,
    });

    const sealed = await encryptSecret(user.id, "mastodon_token", "token");
    await pool.query(
      `INSERT INTO secrets (user_id, field, iv, ciphertext, tag, key_version)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [user.id, "mastodon_token", sealed.iv, sealed.ciphertext, sealed.tag, sealed.key_version],
    );
    const {
      rows: [stored],
    } = await pool.query("SELECT * FROM secrets WHERE user_id = $1 AND field = $2", [
      user.id,
      "mastodon_token",
    ]);
    expect(stored.updated_at).toBeInstanceOf(Date);
    expect(await decryptSecret(user.id, "mastodon_token", stored)).toBe("token");

    // A second key for the same version keeps the first one
    const first = await keyStore.getKey(user.id, 1);
    const again = await keyStore.addKey(user.id, 1, Buffer.from("other"));
    expect(again.wrapped_key.equals(first.wrapped_key)).toBe(true);
  });
});
