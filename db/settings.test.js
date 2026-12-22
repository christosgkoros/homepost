import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { createSettings } from "./settings.js";
import { createSecrets, LocalKeyWrapper } from "../util/secrets.js";

function fakePool(rows = []) {
  const queries = [];
  return { queries, query: async (sql, params) => (queries.push({ sql, params }), { rows }) };
}

describe("createSettings", () => {
  it("says settings need DATABASE_URL", async () => {
    await expect(createSettings(null).get("1")).rejects.toThrow("set DATABASE_URL");
  });

  it("maps the row, with bigints as strings", async () => {
    const pool = fakePool([
      {
        installation_id: "99",
        repo_id: "7",
        repo_full_name: "mona/blog",
        content_dir: "posts",
        front_matter: "yaml",
        url_template: null,
        branch: "live",
        draft: true,
        ai_base_url: "https://llm.example/v1",
        ai_model: "m",
        blog_description: null,
      },
    ]);
    expect(await createSettings(pool).get("1")).toEqual({
      installationId: "99",
      repoId: "7",
      repoFullName: "mona/blog",
      contentDir: "posts",
      frontMatter: "yaml",
      urlTemplate: null,
      branch: "live",
      draft: true,
      aiBaseUrl: "https://llm.example/v1",
      aiModel: "m",
      blogDescription: null,
    });
    expect(pool.queries[0].sql).toMatch(/ai_base_url, ai_model, blog_description FROM settings/);
    expect(pool.queries[0].sql).toMatch(/content_dir, front_matter, url_template,\s+branch, draft/);
    expect(await createSettings(fakePool()).get("1")).toBeNull();
  });

  it("clears the repo when the installation changes, then saves the picked repo", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.saveInstallation("1", "99");
    await settings.saveRepo("1", { id: 7, fullName: "mona/blog" });

    expect(pool.queries[0].sql).toMatch(/ON CONFLICT \(user_id\) DO UPDATE/);
    expect(pool.queries[0].sql).toMatch(/repo_id = NULL/);
    expect(pool.queries[0].params).toEqual(["1", "99"]);
    expect(pool.queries[1].params).toEqual(["1", 7, "mona/blog"]);
  });

  it("clears the installation and repo of whoever used an installation", async () => {
    const pool = fakePool();
    await createSettings(pool).clearInstallation("99");
    expect(pool.queries[0].sql).toMatch(/installation_id = NULL, repo_id = NULL/);
    expect(pool.queries[0].sql).toMatch(/WHERE installation_id = \$1/);
    expect(pool.queries[0].params).toEqual(["99"]);
  });

  it("clears the repo only when it is one of the removed ones", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.removeRepos("99", [7, 8]);
    await settings.removeRepos("99", []);
    expect(pool.queries).toHaveLength(1);
    expect(pool.queries[0].sql).toMatch(/repo_id = ANY\(\$2::bigint\[\]\)/);
    expect(pool.queries[0].sql).not.toMatch(/installation_id = NULL/);
    expect(pool.queries[0].params).toEqual(["99", ["7", "8"]]);
  });

  it("saves publishing settings, storing an empty branch as NULL", async () => {
    const pool = fakePool();
    const values = { contentDir: "posts", frontMatter: "yaml", urlTemplate: "", branch: "" };
    await createSettings(pool).savePublishing("1", { ...values, draft: true });
    expect(pool.queries[0].sql).toMatch(/UPDATE settings SET content_dir = \$2/);
    expect(pool.queries[0].sql).toMatch(/WHERE user_id = \$1/);
    expect(pool.queries[0].params).toEqual(["1", "posts", "yaml", "", null, true]);
  });

  it("saves AI settings, storing empty values as NULL", async () => {
    const pool = fakePool();
    await createSettings(pool).saveAi("1", {
      aiBaseUrl: "https://llm.example/v1",
      aiModel: "",
      blogDescription: "",
    });
    expect(pool.queries[0].sql).toMatch(
      /SET ai_base_url = \$2, ai_model = \$3, blog_description = \$4 WHERE user_id = \$1/,
    );
    expect(pool.queries[0].params).toEqual(["1", "https://llm.example/v1", null, null]);
  });

  describe("secrets", () => {
    // Real envelope encryption with a local master key and an in-memory key store
    function realSecrets() {
      const keys = new Map();
      return createSecrets({
        keyWrapper: new LocalKeyWrapper(crypto.randomBytes(32).toString("base64")),
        keyStore: {
          currentKey: async (userId) => keys.get(`${userId}:1`) || null,
          getKey: async (userId, version) => keys.get(`${userId}:${version}`) || null,
          addKey: async (userId, version, wrapped) => {
            const row = { key_version: version, wrapped_key: wrapped };
            keys.set(`${userId}:${version}`, row);
            return row;
          },
        },
      });
    }

    it("stores only ciphertext and decrypts it on read", async () => {
      const secrets = realSecrets();
      const pool = fakePool();
      await createSettings(pool, secrets).saveSecret("1", "ai_key", "sk-plain-key");
      const [, , iv, ciphertext, tag, keyVersion] = pool.queries[0].params;
      expect(pool.queries[0].sql).toMatch(/ON CONFLICT \(user_id, field\) DO UPDATE/);
      expect(pool.queries[0].params.slice(0, 2)).toEqual(["1", "ai_key"]);
      expect(JSON.stringify(pool.queries[0].params)).not.toContain("sk-plain-key");
      expect(ciphertext.toString("utf8")).not.toContain("sk-plain-key");

      const readPool = fakePool([{ iv, ciphertext, tag, key_version: keyVersion }]);
      expect(await createSettings(readPool, secrets).getSecret("1", "ai_key")).toBe("sk-plain-key");
      expect(readPool.queries[0].params).toEqual(["1", "ai_key"]);
      // The field is bound into the ciphertext: the same record under another field won't open
      await expect(createSettings(readPool, secrets).getSecret("1", "other")).rejects.toThrow(
        "Could not decrypt secret",
      );
    });

    it("returns null when no secret is saved, and deletes by user and field", async () => {
      const pool = fakePool();
      const settings = createSettings(pool, realSecrets());
      expect(await settings.getSecret("1", "ai_key")).toBeNull();
      await settings.deleteSecret("1", "ai_key");
      expect(pool.queries[1].sql).toMatch(
        /DELETE FROM secrets WHERE user_id = \$1 AND field = \$2/,
      );
      expect(pool.queries[1].params).toEqual(["1", "ai_key"]);
    });
  });
});
