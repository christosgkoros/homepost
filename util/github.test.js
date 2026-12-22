import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { commitFile, parseRepo } = require("./github");

describe("commitFile", () => {
  const target = {
    repo: "mona/blog",
    token: "ghs_repo-token",
    author: { name: "Mona", email: "42+mona@users.noreply.github.com" },
  };
  const url = "https://api.github.com/repos/mona/blog/contents/content/notes/a.md";

  function mockGitHub(existing) {
    return vi.fn(async (_url, options) => {
      if (options.method === "PUT") return Response.json({ commit: { sha: "c1" } });
      return existing ? Response.json({ sha: existing }) : new Response("", { status: 404 });
    });
  }

  it("creates the file in the given repo with the given token and author", async () => {
    const fetch = mockGitHub();
    await expect(commitFile("content/notes/a.md", "hi ✓", "A", target, fetch)).resolves.toEqual({
      commit: { sha: "c1" },
    });

    const [putUrl, put] = fetch.mock.calls[1];
    expect(putUrl).toBe(url);
    expect(put.headers.Authorization).toBe("Bearer ghs_repo-token");
    expect(JSON.parse(put.body)).toEqual({
      message: "A",
      content: Buffer.from("hi ✓").toString("base64"),
      author: target.author,
    });
  });

  it("sends the current sha when the file exists", async () => {
    const fetch = mockGitHub("blob1");
    await commitFile("content/notes/a.md", "x", "A", target, fetch);
    expect(fetch.mock.calls[0][0]).toBe(url);
    expect(JSON.parse(fetch.mock.calls[1][1].body).sha).toBe("blob1");
  });

  it("reads and commits on the given branch", async () => {
    const fetch = mockGitHub("blob2");
    await commitFile("content/notes/a.md", "x", "A", { ...target, branch: "release/v2" }, fetch);
    expect(fetch.mock.calls[0][0]).toBe(`${url}?ref=release%2Fv2`);
    expect(fetch.mock.calls[1][0]).toBe(url);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
      branch: "release/v2",
      sha: "blob2",
    });
  });

  it("uses the default branch when none is given", async () => {
    const fetch = mockGitHub();
    await commitFile("content/notes/a.md", "x", "A", { ...target, branch: "" }, fetch);
    expect(fetch.mock.calls[0][0]).toBe(url);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).not.toHaveProperty("branch");
  });

  it("reports failures with the status only", async () => {
    const fetch = vi.fn(async () => new Response("secret details", { status: 403 }));
    await expect(commitFile("a.md", "x", "A", target, fetch)).rejects.toThrow(
      /^GitHub GET a.md failed: 403$/,
    );
  });
});

describe("parseRepo", () => {
  it.each([
    ["owner/repo"],
    ["owner/repo.git"],
    ["owner/repo/"],
    ["https://github.com/owner/repo"],
    ["https://github.com/owner/repo/"],
    ["https://github.com/owner/repo.git"],
    ["http://github.com/owner/repo"],
    ["github.com/owner/repo"],
    ["  owner/repo  "],
  ])("turns %j into owner/repo", (input) => {
    expect(parseRepo(input)).toBe("owner/repo");
  });

  it("returns an empty string when no repo is set", () => {
    expect(parseRepo(undefined)).toBe("");
    expect(parseRepo("")).toBe("");
  });
});
