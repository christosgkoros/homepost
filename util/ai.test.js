import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const ai = require("./ai");
const guard = require("./safeFetch");

const PROVIDER = {
  baseUrl: "https://llm.example/v1",
  model: "small-model",
  apiKey: "sk-secret-key-0000",
  blogDescription: "Notes on APIs",
};

const NO_ENV = { openai_token: undefined, ai_gateway_url: undefined, openai_model: "gpt-x" };

// A fetch that records requests and answers like an OpenAI-compatible provider
function fakeFetch(status = 200, body = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const headers = Object.fromEntries(new Headers(init.headers));
    calls.push({ url: String(url), headers, json: JSON.parse(init.body) });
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

const NOTE = () => ({ note: "My note", title: "", tags: "" });

afterEach(() => vi.restoreAllMocks());

describe("resolveProvider and aiAvailable", () => {
  const userSettings = { aiBaseUrl: "https://llm.example/v1", aiModel: "m", blogDescription: "d" };

  it("uses the user's settings first, with their decrypted key", async () => {
    const loadKey = vi.fn(async () => "sk-user");
    const config = { ...NO_ENV, openai_token: "sk-env" };
    expect(await ai.resolveProvider(userSettings, config, loadKey)).toEqual({
      baseUrl: "https://llm.example/v1",
      model: "m",
      blogDescription: "d",
      apiKey: "sk-user",
    });
    expect(ai.aiAvailable(userSettings, NO_ENV)).toBe(true);
  });

  it("counts a base URL and model as configured, without a key", async () => {
    const provider = await ai.resolveProvider(userSettings, NO_ENV, async () => null);
    expect(provider.apiKey).toBe("");
    expect(ai.aiAvailable({ aiBaseUrl: "https://x.example", aiModel: null }, NO_ENV)).toBe(false);
  });

  it("falls back to OPENAI_TOKEN when the user has no provider, without loading a key", async () => {
    const loadKey = vi.fn();
    const config = { ...NO_ENV, openai_token: "sk-env" };
    const provider = await ai.resolveProvider({ aiBaseUrl: null, aiModel: null }, config, loadKey);
    expect(provider).toMatchObject({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-x",
      apiKey: "sk-env",
    });
    expect(loadKey).not.toHaveBeenCalled();
    expect(ai.aiAvailable({}, config)).toBe(true);
  });

  it("falls back to the AI gateway, which gets its key on fg-api-key", async () => {
    const config = {
      ...NO_ENV,
      openai_token: "sk-env",
      ai_gateway_url: "https://team.gateway.example/openai/v1",
      ai_gateway_key: "gw-key",
    };
    expect(await ai.resolveProvider({}, config, vi.fn())).toMatchObject({
      baseUrl: "https://team.gateway.example/openai/v1",
      apiKey: "",
      headers: { "fg-api-key": "gw-key" },
    });
  });

  it("has nothing when neither the user nor the env sets up AI", async () => {
    expect(await ai.resolveProvider({}, NO_ENV, vi.fn())).toBeNull();
    expect(ai.aiAvailable({}, NO_ENV)).toBe(false);
    expect(ai.aiAvailable(null, NO_ENV)).toBe(false);
  });
});

describe("populateWithAI", () => {
  it("calls the provider's base URL and model with its key and blog description", async () => {
    const { calls, fetch } = fakeFetch(200, completion('{"title":"Hello","tags":["apis","ai"]}'));
    const data = await ai.populateWithAI(NOTE(), PROVIDER, fetch);
    expect(data).toEqual({ note: "My note", title: "Hello", tags: "apis ai" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://llm.example/v1/chat/completions");
    expect(calls[0].headers.authorization).toBe("Bearer sk-secret-key-0000");
    expect(calls[0].json.model).toBe("small-model");
    expect(calls[0].json.response_format.type).toBe("json_schema");
    expect(calls[0].json).not.toHaveProperty("reasoning_effort");
    expect(calls[0].json.messages[0].content).toContain('a blog described as "Notes on APIs"');
    expect(calls[0].json.messages[0].content).toContain("My note");
  });

  it("keeps fields the user filled in and sends no Authorization without a key", async () => {
    const { calls, fetch } = fakeFetch(200, completion('{"title":"Other","tags":["x"]}'));
    const data = await ai.populateWithAI(
      { note: "n", title: "Mine", tags: "" },
      { ...PROVIDER, apiKey: "", blogDescription: "" },
      fetch,
    );
    expect(data).toMatchObject({ title: "Mine", tags: "x" });
    expect(calls[0].headers).not.toHaveProperty("authorization");
    expect(calls[0].json.messages[0].content).toContain("For the following note for a blog:");
  });

  it("sends the env gateway's key on fg-api-key and no Authorization", async () => {
    const { calls, fetch } = fakeFetch(200, completion('{"title":"T","tags":["x"]}'));
    const provider = ai.envProvider({
      ...NO_ENV,
      ai_gateway_url: "https://team.gateway.example/openai/v1",
      ai_gateway_key: "gw-key",
    });
    await ai.populateWithAI(NOTE(), provider, fetch);
    expect(calls[0].url).toBe("https://team.gateway.example/openai/v1/chat/completions");
    expect(calls[0].headers["fg-api-key"]).toBe("gw-key");
    expect(calls[0].headers).not.toHaveProperty("authorization");
    expect(calls[0].json.model).toBe("gpt-x");
  });

  it("does not retry a failed call", async () => {
    const { calls, fetch } = fakeFetch(500, { error: { message: "Upstream broke" } });
    await expect(ai.populateWithAI(NOTE(), PROVIDER, fetch)).rejects.toThrow("Upstream broke");
    expect(calls).toHaveLength(1);
  });
});

describe("safeFetch", () => {
  it("is the SDK's fetch by default, with a 30 s timeout", async () => {
    const spy = vi.spyOn(guard, "safeFetch").mockResolvedValue(
      new Response(JSON.stringify(completion('{"title":"T","tags":["a"]}')), {
        headers: { "content-type": "application/json" },
      }),
    );
    await ai.populateWithAI(NOTE(), PROVIDER);
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, options] = spy.mock.calls[0];
    expect(url).toBe("https://llm.example/v1/chat/completions");
    expect(options).toMatchObject({ method: "POST", timeoutMs: 30_000 });
    expect(options.headers.authorization).toBe("Bearer sk-secret-key-0000");
  });

  it("refuses private addresses, and the error names the guard's reason", async () => {
    const error = await ai
      .populateWithAI(NOTE(), { ...PROVIDER, baseUrl: "https://127.0.0.1/v1" })
      .catch((err) => err);
    expect(ai.errorMessage(error)).toBe("127.0.0.1 resolves to a blocked address");
  });
});
