import { describe, expect, it } from "vitest";
import { createSettings } from "./settings.js";

function fakePool(rows = []) {
  const queries = [];
  return { queries, query: async (sql, params) => (queries.push({ sql, params }), { rows }) };
}

describe("createSettings", () => {
  it("says settings need DATABASE_URL", async () => {
    await expect(createSettings(null).get("1")).rejects.toThrow("set DATABASE_URL");
  });

  it("maps the row, with bigints as strings", async () => {
    const pool = fakePool([{ installation_id: "99", repo_id: "7", repo_full_name: "mona/blog" }]);
    expect(await createSettings(pool).get("1")).toEqual({
      installationId: "99",
      repoId: "7",
      repoFullName: "mona/blog",
    });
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
});
