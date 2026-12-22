import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ai = require("./ai");

const PROVIDER = {
  baseUrl: "https://llm.example/v1",
  model: "small-model",
  apiKey: "sk-secret-key-0000",
  blogDescription: "Notes on APIs",
};

// A fetch that records requests and answers like an OpenAI-compatible provider
function fakeFetch(status = 200, body = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), ...init, json: JSON.parse(init.body) });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetch };
}

function completion(content) {
  return { id: "1", object: "chat.completion", choices: [{ index: 0, message: { content } }] };
}

describe("populateWithAI", () => {
  it("calls the user's base URL and model with their key and blog description", async () => {
    const { calls, fetch } = fakeFetch(200, completion('{"title":"Hello","tags":["apis","ai"]}'));
    const data = await ai.populateWithAI({ note: "My note", title: "", tags: "" }, PROVIDER, fetch);
    expect(data).toEqual({ note: "My note", title: "Hello", tags: "apis ai" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://llm.example/v1/chat/completions");
    expect(calls[0].headers.authorization || calls[0].headers.Authorization).toBe(
      "Bearer sk-secret-key-0000",
    );
    expect(calls[0].json.model).toBe("small-model");
    expect(calls[0].json.messages[0].content).toContain('a blog described as "Notes on APIs"');
    expect(calls[0].json.messages[0].content).toContain("My note");
    expect(calls[0].json.messages[0].content).not.toContain("apis, software and working in tech");
  });

  it("keeps fields the user filled in and sends no Authorization without a key", async () => {
    const { calls, fetch } = fakeFetch(200, completion('{"title":"Other","tags":["x"]}'));
    const data = await ai.populateWithAI(
      { note: "n", title: "Mine", tags: "" },
      { ...PROVIDER, apiKey: "", blogDescription: null },
      fetch,
    );
    expect(data.title).toBe("Mine");
    expect(data.tags).toBe("x");
    const names = Object.keys(calls[0].headers).map((name) => name.toLowerCase());
    expect(names).not.toContain("authorization");
    expect(calls[0].json.messages[0].content).toContain("For the following note for a blog:");
  });

  it("sends requests through safeFetch by default, so private addresses are refused", async () => {
    await expect(
      ai.populateWithAI(
        { note: "n", title: "", tags: "" },
        { ...PROVIDER, baseUrl: "https://127.0.0.1/v1" },
      ),
    ).rejects.toThrow();
    await expect(ai.guardedFetch("https://127.0.0.1/v1/models")).rejects.toMatchObject({
      code: "blocked_address",
    });
  });
});

describe("testConnection", () => {
  it("reports success after one minimal call", async () => {
    const { calls, fetch } = fakeFetch(200, completion("OK"));
    expect(await ai.testConnection(PROVIDER, fetch)).toEqual({
      ok: true,
      message: "Connected to small-model.",
    });
    expect(calls).toHaveLength(1); //no retries
    expect(calls[0].json.response_format).toBeUndefined();
  });

  it("reports the provider's error message", async () => {
    const { fetch } = fakeFetch(401, { error: { message: "Incorrect API key provided" } });
    const result = await ai.testConnection(PROVIDER, fetch);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Incorrect API key provided");
  });

  it("reports the SSRF guard's reason for a blocked address", async () => {
    const result = await ai.testConnection({ ...PROVIDER, baseUrl: "https://10.0.0.1/v1" });
    expect(result).toEqual({ ok: false, message: "10.0.0.1 resolves to a blocked address" });
  });

  it("makes no call when nothing is configured", async () => {
    const { calls, fetch } = fakeFetch();
    expect((await ai.testConnection({ baseUrl: "", model: "" }, fetch)).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("maskKey and isConfigured", () => {
  it("shows only … and the last 4 characters of a long key", () => {
    expect(ai.maskKey("sk-abcdefghijkl1234")).toBe("…1234");
    expect(ai.maskKey("short-key")).toBe("…");
    expect(ai.maskKey("")).toBe("");
  });

  it("needs a base URL and a model, but not a key", () => {
    expect(ai.isConfigured({ baseUrl: "https://x.example", model: "m" })).toBe(true);
    expect(ai.isConfigured({ baseUrl: "https://x.example", model: null })).toBe(false);
    expect(ai.isConfigured(null)).toBe(false);
  });
});

describe("parseAiForm", () => {
  it("trims values, drops trailing slashes and accepts an all-empty form", () => {
    expect(
      ai.parseAiForm({
        ai_base_url: " https://x.example/v1/ ",
        ai_model: " m ",
        blog_description: " a\n b ",
        ai_key: " k ",
        ai_key_remove: "on",
      }),
    ).toEqual({
      values: { aiBaseUrl: "https://x.example/v1", aiModel: "m", blogDescription: "a b" },
      key: "k",
      removeKey: true,
      errors: [],
    });
    expect(ai.parseAiForm({}).errors).toEqual([]);
  });
});
