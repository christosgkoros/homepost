import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { createSettings, OPENROUTER_KEY_FIELD } from "./settings.js";
import { createSecrets, LocalKeyWrapper } from "../util/secrets.js";

// Real envelope encryption with a local master key and an in-memory key store
function memorySecrets() {
  const keys = new Map();
  return createSecrets({
    keyWrapper: new LocalKeyWrapper(crypto.randomBytes(32).toString("base64")),
    keyStore: {
      currentKey: async (userId) => keys.get(`${userId}:1`) || null,
      getKey: async (userId, version) => keys.get(`${userId}:${version}`) || null,
      addKey: async (userId, version, wrapped) => {
        const id = `${userId}:${version}`;
        if (!keys.has(id)) keys.set(id, { key_version: version, wrapped_key: wrapped });
        return keys.get(id);
      },
    },
  });
}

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
        path_template: "{slug}.md",
        front_matter: "yaml",
        url_template: null,
        branch: "live",
        draft: true,
        ai_model: "anthropic/claude-x",
        blog_description: null,
        generator: "jekyll",
        image_dir: "assets/images",
        image_url: null,
        extra_front_matter: [{ key: "layout", value: "post" }],
        site_skips_drafts: true,
        date_key: "pubDate",
        tags_key: "none",
        description_key: "summary",
        hexo_deploys: true,
      },
    ]);
    expect(await createSettings(pool).get("1")).toEqual({
      installationId: "99",
      repoId: "7",
      repoFullName: "mona/blog",
      contentDir: "posts",
      pathTemplate: "{slug}.md",
      frontMatter: "yaml",
      urlTemplate: null,
      branch: "live",
      draft: true,
      aiModel: "anthropic/claude-x",
      blogDescription: null,
      generator: "jekyll",
      imageDir: "assets/images",
      imageUrl: null,
      extraFrontMatter: [{ key: "layout", value: "post" }],
      siteSkipsDrafts: true,
      dateKey: "pubDate",
      tagsKey: "none",
      descriptionKey: "summary",
      hexoDeploys: true,
      requiredKeys: null,
      imageKey: null,
    });
    expect(pool.queries[0].sql).toMatch(
      /content_dir, path_template, front_matter,\s+url_template, branch, draft, ai_model, blog_description/,
    );
    expect(pool.queries[0].sql).toMatch(
      /repo_last_used_at,\s+generator, image_dir, image_url, extra_front_matter, site_skips_drafts, date_key, tags_key,\s+description_key, hexo_deploys, required_keys, image_key\s+FROM settings/,
    );
    const requiredKeys = { source: "posts", keys: [{ key: "title" }] };
    expect(
      (await createSettings(fakePool([{ required_keys: requiredKeys }])).get("1")).requiredKeys,
    ).toEqual(requiredKeys);
    expect((await createSettings(fakePool([{}])).get("1")).hexoDeploys).toBe(false);
    expect((await createSettings(fakePool([{}])).get("1")).extraFrontMatter).toBeNull();
    // NULL means the generator's default key names, and no description
    expect(await createSettings(fakePool([{}])).get("1")).toMatchObject({
      dateKey: null,
      tagsKey: null,
      descriptionKey: null,
    });
    // NULL means the site may publish draft: true pages
    expect(
      (await createSettings(fakePool([{ site_skips_drafts: null }])).get("1")).siteSkipsDrafts,
    ).toBe(false);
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

  it("saves the required keys as JSON, clears them with null", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.saveRequiredKeys("1", { source: "schema", keys: [{ key: "a", type: "date" }] });
    await settings.saveRequiredKeys("1", null);
    expect(pool.queries[0].sql).toMatch(/SET required_keys = \$2::jsonb WHERE user_id = \$1/);
    expect(pool.queries.map(({ params }) => params)).toEqual([
      ["1", '{"source":"schema","keys":[{"key":"a","type":"date"}]}'],
      ["1", null],
    ]);
  });

  it("forgets the required keys with the repo, and when the site type or folder changes", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.saveInstallation("1", "99");
    await settings.saveRepo("1", { id: 7, fullName: "mona/blog" });
    await settings.clearRepo("1");
    await settings.clearInstallation("99");
    await settings.removeRepos("99", [7]);
    await settings.savePublishing("1", { contentDir: "posts", generator: "hugo" });
    await settings.saveSetup("1", { contentDir: "posts", generator: "hugo" });
    const [install, repo, clear, uninstall, removed, publishing, setup] = pool.queries.map(
      ({ sql }) => sql.replace(/\s+/g, " "),
    );
    for (const sql of [install, clear, uninstall, removed]) {
      expect(sql).toContain("required_keys = NULL");
    }
    expect(repo).toContain(
      "CASE WHEN repo_id IS DISTINCT FROM $2 THEN NULL ELSE required_keys END",
    );
    // savePublishing's generator is $8 and folder $2, saveSetup's $2 and $3
    expect(publishing).toContain(
      "CASE WHEN generator IS DISTINCT FROM $8 OR content_dir IS DISTINCT FROM $2 THEN NULL",
    );
    expect(setup).toContain(
      "CASE WHEN generator IS DISTINCT FROM $2 OR content_dir IS DISTINCT FROM $3 THEN NULL",
    );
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

  it("saves publishing settings, storing an empty branch and path template as NULL", async () => {
    const pool = fakePool();
    const values = { contentDir: "posts", frontMatter: "yaml", urlTemplate: "", branch: "" };
    await createSettings(pool).savePublishing("1", { ...values, draft: true, generator: "hugo" });
    await createSettings(pool).savePublishing("1", {
      ...values,
      pathTemplate: "{slug}.md",
      imageDir: "assets/images",
      imageUrl: "/assets/images",
      dateKey: "pubDatetime",
      tagsKey: "keywords",
      descriptionKey: "description",
    });
    expect(pool.queries[0].sql).toMatch(/UPDATE settings SET content_dir = \$2/);
    expect(pool.queries[0].sql).toMatch(
      /path_template = \$7, generator = \$8, image_dir = \$9, image_url = \$10,\s+extra_front_matter = \$11::jsonb, site_skips_drafts = \$12, date_key = \$13, tags_key = \$14,\s+description_key = \$15, required_keys = CASE/,
    );
    expect(pool.queries[0].params).toEqual([
      "1",
      "posts",
      "yaml",
      "",
      null,
      true,
      null,
      "hugo",
      null,
      null,
      null,
      false,
      null,
      null,
      null,
    ]);
    expect(pool.queries[1].params[6]).toBe("{slug}.md");
    expect(pool.queries[1].params[7]).toBeNull();
    expect(pool.queries[1].params.slice(8)).toEqual([
      "assets/images",
      "/assets/images",
      null,
      false,
      "pubDatetime",
      "keywords",
      "description",
    ]);
  });

  it("saves extra front matter as a JSON array in order, and none as NULL", async () => {
    const pool = fakePool();
    const extraFrontMatter = [
      { key: "layout", value: "post" },
      { key: "categories", value: ["a", "b"] },
      { key: "comments", value: false },
    ];
    await createSettings(pool).savePublishing("1", { contentDir: "c", extraFrontMatter });
    await createSettings(pool).savePublishing("1", { contentDir: "c", extraFrontMatter: [] });
    expect(JSON.parse(pool.queries[0].params[10])).toEqual(extraFrontMatter);
    expect(pool.queries[1].params[10]).toBeNull();
  });

  it("saves the site type, folder and defaults picked on /setup/content", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.saveSetup("1", {
      generator: "jekyll",
      contentDir: "_posts",
      pathTemplate: "{yyyy}-{mm}-{dd}-{slug}.md",
      frontMatter: "yaml",
      imageDir: "assets/images",
      imageUrl: "/blog/assets/images",
      extraFrontMatter: [{ key: "layout", value: "post" }],
      urlTemplate: "https://mona.github.io/blog/{yyyy}/{mm}/{dd}/{slug}.html",
    });
    await settings.saveSetup("1", {
      generator: "hugo",
      contentDir: "content",
      pathTemplate: "{yyyy}/{mm}/{dd}/{slug}.md",
      frontMatter: "toml",
      imageDir: "static/images",
      imageUrl: "/images",
      extraFrontMatter: [],
      urlTemplate: null,
      siteSkipsDrafts: true,
      hexoDeploys: true,
      tagsKey: "none",
    });
    expect(pool.queries[0].sql).toMatch(
      /url_template = COALESCE\(\$9, url_template\), site_skips_drafts = \$10, hexo_deploys = \$11,\s+tags_key = COALESCE\(\$12, tags_key\)/,
    );
    expect(pool.queries[0].sql).toMatch(/WHERE user_id = \$1$/);
    expect(pool.queries[0].params).toEqual([
      "1",
      "jekyll",
      "_posts",
      "{yyyy}-{mm}-{dd}-{slug}.md",
      "yaml",
      "assets/images",
      "/blog/assets/images",
      '[{"key":"layout","value":"post"}]',
      "https://mona.github.io/blog/{yyyy}/{mm}/{dd}/{slug}.html",
      false,
      false,
      null,
      null,
      null,
      null,
    ]);
    expect(pool.queries[1].params.slice(7, 12)).toEqual([null, null, true, true, "none"]);
  });

  it("saves Astro's schema keys at setup, and the image key from the check", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.saveSetup("1", {
      generator: "astro",
      contentDir: "src/content/blog",
      frontMatter: "yaml",
      tagsKey: "tags",
      dateKey: "pubDate",
      descriptionKey: null,
      imageKey: "heroImage",
    });
    await settings.saveImageKey("1", "");
    const sql = pool.queries[0].sql.replace(/\s+/g, " ");
    expect(sql).toContain("date_key = COALESCE($13, date_key)");
    expect(sql).toContain(
      "description_key = CASE WHEN $2 = 'astro' THEN $14 ELSE description_key END",
    );
    expect(sql).toContain("image_key = $15");
    expect(pool.queries[0].params.slice(11)).toEqual(["tags", "pubDate", null, "heroImage"]);
    expect(pool.queries[1].sql).toBe("UPDATE settings SET image_key = $2 WHERE user_id = $1");
    expect(pool.queries[1].params).toEqual(["1", null]);
  });

  it("saves the AI model and blog description, storing empty values as NULL", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.saveAi("1", { aiModel: "openai/x", blogDescription: "" });
    await settings.saveAi("1", { aiModel: "", blogDescription: "bees" });
    expect(pool.queries[0].sql).toMatch(
      /SET ai_model = \$2, blog_description = \$3 WHERE user_id = \$1/,
    );
    expect(pool.queries[0].params).toEqual(["1", "openai/x", null]);
    expect(pool.queries[1].params).toEqual(["1", null, "bees"]);
  });

  it("clears only the AI model", async () => {
    const pool = fakePool();
    await createSettings(pool).clearAiModel("1");
    expect(pool.queries[0].sql).toBe("UPDATE settings SET ai_model = NULL WHERE user_id = $1");
    expect(pool.queries[0].params).toEqual(["1"]);
  });

  it("records when the repo was last used, and forgets the repo with it on disconnect", async () => {
    const pool = fakePool();
    const settings = createSettings(pool);
    await settings.markRepoUsed("1");
    await settings.clearRepo("1");
    expect(pool.queries[0].sql).toBe(
      "UPDATE settings SET repo_last_used_at = now() WHERE user_id = $1",
    );
    expect(pool.queries[1].sql).toMatch(
      /installation_id = NULL, repo_id = NULL, repo_full_name = NULL,\s+repo_last_used_at = NULL, required_keys = NULL WHERE user_id = \$1/,
    );
    expect(pool.queries.map((q) => q.params)).toEqual([["1"], ["1"]]);

    const at = new Date("2026-12-20T09:15:00Z");
    expect(
      (await createSettings(fakePool([{ repo_last_used_at: at }])).get("1")).repoLastUsedAt,
    ).toBe(at);
  });

  describe("OpenRouter key", () => {
    it("says when a stored key was last used without decrypting it, and records use", async () => {
      const at = new Date("2026-12-20T09:15:00Z");
      const stored = fakePool([{ last_used_at: at }]);
      const settings = createSettings(stored, null); //any decryption attempt would throw
      expect(await settings.getOpenRouterConnection(7)).toEqual({ lastUsedAt: at });
      await settings.markOpenRouterUsed(7);
      expect(stored.queries[1].sql).toBe(
        "UPDATE secrets SET last_used_at = now() WHERE user_id = $1 AND field = $2",
      );
      expect(stored.queries.map((q) => q.params)).toEqual([
        ["7", OPENROUTER_KEY_FIELD],
        ["7", OPENROUTER_KEY_FIELD],
      ]);
      expect(await createSettings(fakePool(), null).getOpenRouterConnection(7)).toBeNull();
    });

    it("forgets the last use when a new key replaces the old one", async () => {
      const pool = fakePool();
      await createSettings(pool, memorySecrets()).saveOpenRouterKey("7", "sk-or-plain");
      expect(pool.queries[0].sql).toMatch(/updated_at = now\(\), last_used_at = NULL/);
    });

    it("stores only ciphertext and round-trips it", async () => {
      const secrets = memorySecrets();
      const writer = fakePool();
      await createSettings(writer, secrets).saveOpenRouterKey("7", "sk-or-plain");

      const [{ sql, params }] = writer.queries;
      expect(sql).toMatch(/INSERT INTO secrets[\s\S]*ON CONFLICT \(user_id, field\) DO UPDATE/);
      const [userId, field, iv, ciphertext, tag, key_version] = params;
      expect([userId, field, key_version]).toEqual(["7", OPENROUTER_KEY_FIELD, 1]);
      expect(OPENROUTER_KEY_FIELD).toBe("openrouter_key");
      expect(JSON.stringify(params)).not.toContain("sk-or-plain");
      expect(ciphertext.toString("utf8")).not.toContain("sk-or-plain");

      const reader = fakePool([{ iv, ciphertext, tag, key_version }]);
      expect(await createSettings(reader, secrets).getOpenRouterKey("7")).toBe("sk-or-plain");
      expect(reader.queries[0].params).toEqual(["7", OPENROUTER_KEY_FIELD]);
      // Another user's row can't be opened with this one's keys
      await expect(createSettings(reader, secrets).getOpenRouterKey("8")).rejects.toThrow(
        "Could not decrypt secret",
      );
    });

    it("says whether a key is stored without decrypting it", async () => {
      const secrets = null; //any decryption attempt would throw
      const stored = fakePool([{ "?column?": 1 }]);
      expect(await createSettings(stored, secrets).hasOpenRouterKey(7)).toBe(true);
      expect(stored.queries[0].sql).toMatch(/SELECT 1 FROM secrets/);
      expect(stored.queries[0].params).toEqual(["7", OPENROUTER_KEY_FIELD]);
      expect(await createSettings(fakePool(), secrets).hasOpenRouterKey(7)).toBe(false);
    });

    it("returns null when no key is stored, and deletes by user and field", async () => {
      const pool = fakePool();
      const settings = createSettings(pool, memorySecrets());
      expect(await settings.getOpenRouterKey("7")).toBeNull();
      await settings.deleteOpenRouterKey("7");
      expect(pool.queries[1].sql).toMatch(
        /DELETE FROM secrets WHERE user_id = \$1 AND field = \$2/,
      );
      expect(pool.queries[1].params).toEqual(["7", OPENROUTER_KEY_FIELD]);
    });
  });
});
