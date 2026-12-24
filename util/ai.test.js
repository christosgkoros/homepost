import { describe, expect, it } from "vitest";
import {
  populateWithAI,
  createClient,
  errorMessage,
  OPENROUTER_BASE_URL,
  DEFAULT_MODEL,
} from "./ai.js";

// Records each request and answers with the given status and a suggestion
function fakeFetch(status = 200, tags = ["a", "b"]) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({
      url: String(url),
      headers: new Headers(init.headers),
      body: JSON.parse(init.body),
    });
    const body =
      status === 200
        ? { choices: [{ message: { content: JSON.stringify({ title: "T", tags }) } }] }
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
  it("drops suggested tags with no letter or digit", async () => {
    const { fetch } = fakeFetch(200, ["🎉", "---", "🎉party", "日本"]);
    const data = await populateWithAI(note(), { apiKey: "sk-or-user" }, { fetch });

    expect(data.tags).toBe("🎉party 日本");
  });

  it("calls OpenRouter with the user's key, attribution headers and the default model", async () => {
    const { fetch, calls } = fakeFetch();
    const data = await populateWithAI(note(), { apiKey: "sk-or-user" }, { fetch });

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
      { fetch },
    );
    expect(calls[0].body.model).toBe("anthropic/claude-x");
    const prompt = calls[0].body.messages[0].content;
    expect(prompt).toContain("a blog about gardening and bees");
    expect(prompt).not.toContain("apis, software and working in tech");
    expect(prompt).toContain("A note about things");
  });

  it("sends the note without photo references", async () => {
    const { fetch, calls } = fakeFetch();
    const data = { note: "Bees.\n\n![hive](photo:1)\n\nHoney.", title: "", tags: "" };
    await populateWithAI(data, { apiKey: "k" }, { fetch });
    const prompt = calls[0].body.messages[0].content;
    expect(prompt).toContain("Bees.\n\nHoney.");
    expect(prompt).not.toContain("photo:");
    expect(data.note).toBe("Bees.\n\n![hive](photo:1)\n\nHoney.");
  });

  it("refuses without the user's key, even with the old env vars set, and calls nothing", async () => {
    const { fetch, calls } = fakeFetch();
    const saved = { ...process.env };
    Object.assign(process.env, {
      OPENAI_TOKEN: "sk-env",
      AI_GATEWAY_URL: "https://gw.example/v1",
      AI_GATEWAY_KEY: "gk",
    });
    try {
      await expect(populateWithAI(note(), { model: "x" }, { fetch })).rejects.toThrow(
        "No AI provider",
      );
    } finally {
      for (const key of ["OPENAI_TOKEN", "AI_GATEWAY_URL", "AI_GATEWAY_KEY"]) {
        if (key in saved) process.env[key] = saved[key];
        else delete process.env[key];
      }
    }
    expect(calls).toHaveLength(0);
  });

  it("does not retry a failed request", async () => {
    const { fetch, calls } = fakeFetch(500);
    await expect(populateWithAI(note(), { apiKey: "k" }, { fetch })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("createClient", () => {
  it("sets a 30 s timeout and no retries", () => {
    const { openai } = createClient({ apiKey: "k" });
    expect(openai.timeout).toBe(30_000);
    expect(openai.maxRetries).toBe(0);
    expect(openai.baseURL).toBe(OPENROUTER_BASE_URL);
  });

  it("returns no client without the user's key", () => {
    expect(createClient({})).toBeNull();
    expect(createClient()).toBeNull();
  });
});

it("bounds error messages", () => {
  expect(errorMessage(new Error("x".repeat(1000)))).toHaveLength(300);
  expect(errorMessage(null)).toBe("Unknown error");
});
