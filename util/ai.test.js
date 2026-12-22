import { describe, expect, it } from "vitest";
import {
  populateWithAI,
  envAvailable,
  createClient,
  errorMessage,
  OPENROUTER_BASE_URL,
  DEFAULT_MODEL,
} from "./ai.js";

const NO_ENV = { openai_model: "gpt-6-luna" };

// Records each request and answers with the given status and a suggestion
function fakeFetch(status = 200) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({
      url: String(url),
      headers: new Headers(init.headers),
      body: JSON.parse(init.body),
    });
    const body =
      status === 200
        ? { choices: [{ message: { content: JSON.stringify({ title: "T", tags: ["a", "b"] }) } }] }
        : { error: { message: "Upstream secret detail" } };
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, calls };
}

const note = () => ({ note: "A note about things", title: "", tags: "" });

describe("populateWithAI", () => {
  it("calls OpenRouter with the user's key, attribution headers and the default model", async () => {
    const { fetch, calls } = fakeFetch();
    const data = await populateWithAI(note(), { apiKey: "sk-or-user" }, { config: NO_ENV, fetch });

    expect(data).toMatchObject({ title: "T", tags: "a b" });
    expect(calls).toHaveLength(1);
    const [{ url, headers, body }] = calls;
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(headers.get("authorization")).toBe("Bearer sk-or-user");
    expect(headers.get("http-referer")).toMatch(/^https:\/\//);
    expect(headers.get("x-title")).toBe("Homepost");
    expect(body.model).toBe(DEFAULT_MODEL);
    expect(DEFAULT_MODEL).toBe("openai/gpt-6-luna");
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.strict).toBe(true);
  });

  it("uses the user's model and blog description", async () => {
    const { fetch, calls } = fakeFetch();
    await populateWithAI(
      note(),
      { apiKey: "k", model: "anthropic/claude-x", blogDescription: "gardening and bees" },
      { config: NO_ENV, fetch },
    );
    expect(calls[0].body.model).toBe("anthropic/claude-x");
    const prompt = calls[0].body.messages[0].content;
    expect(prompt).toContain("a blog about gardening and bees");
    expect(prompt).not.toContain("apis, software and working in tech");
    expect(prompt).toContain("A note about things");
  });

  it("falls back to OPENAI_TOKEN when the user has no key", async () => {
    const { fetch, calls } = fakeFetch();
    const config = { ...NO_ENV, openai_token: "sk-env" };
    await populateWithAI(note(), { model: "ignored" }, { config, fetch });
    expect(calls[0].url).toBe("https://api.openai.com/v1/chat/completions");
    expect(calls[0].headers.get("authorization")).toBe("Bearer sk-env");
    expect(calls[0].body.model).toBe("gpt-6-luna");
    expect(calls[0].body).not.toHaveProperty("reasoning_effort");
  });

  it("falls back to the AI gateway without a bearer token", async () => {
    const { fetch, calls } = fakeFetch();
    const config = { ...NO_ENV, ai_gateway_url: "https://gw.example/v1", ai_gateway_key: "gk" };
    await populateWithAI(note(), {}, { config, fetch });
    expect(calls[0].url).toBe("https://gw.example/v1/chat/completions");
    expect(calls[0].headers.get("fg-api-key")).toBe("gk");
    expect(calls[0].headers.get("authorization")).toBeNull();
  });

  it("prefers the user's key over the env fallback", async () => {
    const { fetch, calls } = fakeFetch();
    const config = { ...NO_ENV, openai_token: "sk-env" };
    await populateWithAI(note(), { apiKey: "sk-or-user" }, { config, fetch });
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(calls[0].headers.get("authorization")).toBe("Bearer sk-or-user");
  });

  it("refuses without any provider and calls nothing", async () => {
    const { fetch, calls } = fakeFetch();
    await expect(populateWithAI(note(), {}, { config: NO_ENV, fetch })).rejects.toThrow(
      "No AI provider",
    );
    expect(calls).toHaveLength(0);
  });

  it("does not retry a failed request", async () => {
    const { fetch, calls } = fakeFetch(500);
    await expect(
      populateWithAI(note(), { apiKey: "k" }, { config: NO_ENV, fetch }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("createClient", () => {
  it("sets a 30 s timeout and no retries", () => {
    const { openai } = createClient({ apiKey: "k" }, { config: NO_ENV });
    expect(openai.timeout).toBe(30_000);
    expect(openai.maxRetries).toBe(0);
    expect(openai.baseURL).toBe(OPENROUTER_BASE_URL);
  });
});

it("knows the env fallback and bounds error messages", () => {
  expect(envAvailable(NO_ENV)).toBe(false);
  expect(envAvailable({ openai_token: "t" })).toBe(true);
  expect(envAvailable({ ai_gateway_url: "https://gw" })).toBe(true);
  expect(errorMessage(new Error("x".repeat(1000)))).toHaveLength(300);
  expect(errorMessage(null)).toBe("Unknown error");
});
