import { describe, it, expect, vi } from "vitest";
import {
  createOpenRouterClient,
  createPkce,
  codeChallenge,
  authorizeUrl,
  OpenRouterError,
  MODELS_TTL_MS,
} from "./openrouter.js";

const KEY = "sk-or-v1-secret-key-value";
const BODY_SECRET = "body-secret-detail";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function caught(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
}

function expectNoSecrets(err) {
  const text = [err.message, err.stack, JSON.stringify(err), String(err.cause ?? "")].join("\n");
  expect(text).not.toContain(KEY);
  expect(text).not.toContain(BODY_SECRET);
}

describe("authorizeUrl", () => {
  it("builds the OpenRouter auth URL with S256 and the Homepost key label", () => {
    const url = new URL(
      authorizeUrl({
        callbackUrl: "https://homepost.example/connect/openrouter/callback?x=1",
        codeChallenge: "challenge-value",
        state: "state-value",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      callback_url: "https://homepost.example/connect/openrouter/callback?x=1",
      code_challenge: "challenge-value",
      code_challenge_method: "S256",
      state: "state-value",
      key_label: "Homepost",
    });
  });

  it("requires a callback URL, challenge and state", () => {
    expect(() => authorizeUrl({ codeChallenge: "c", state: "s" })).toThrow();
    expect(() => authorizeUrl({ callbackUrl: "https://a.example", state: "s" })).toThrow();
    expect(() => authorizeUrl({ callbackUrl: "https://a.example", codeChallenge: "c" })).toThrow();
  });

  it("is also available on the client", () => {
    expect(createOpenRouterClient({ fetch: vi.fn() }).authorizeUrl).toBe(authorizeUrl);
  });
});

describe("PKCE", () => {
  it("matches the RFC 7636 appendix B vector", () => {
    const octets = [
      116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77,
      105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
    ];
    const verifier = Buffer.from(octets).toString("base64url");
    expect(verifier).toBe("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    expect(codeChallenge(verifier)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("makes a 32-byte base64url verifier and its challenge", () => {
    const { codeVerifier, codeChallenge: challenge } = createPkce();
    expect(codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(codeVerifier, "base64url")).toHaveLength(32);
    expect(challenge).toBe(codeChallenge(codeVerifier));
    expect(createPkce().codeVerifier).not.toBe(codeVerifier);
  });
});

describe("exchangeCode", () => {
  it("posts the code and verifier as JSON without a bearer key and returns the key", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ key: KEY, user_id: "u1" }));
    const client = createOpenRouterClient({ fetch });
    await expect(
      client.exchangeCode({ code: "the-code", codeVerifier: "the-verifier" }),
    ).resolves.toBe(KEY);

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/auth/keys");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers["content-type"]).toBe("application/json");
    expect(init.headers.authorization).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({
      code: "the-code",
      code_verifier: "the-verifier",
      code_challenge_method: "S256",
    });
  });

  it("fails with the status only on an HTTP error", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: { message: BODY_SECRET, key: KEY } }, 403));
    const err = await caught(
      createOpenRouterClient({ fetch }).exchangeCode({ code: "c", codeVerifier: "v" }),
    );
    expect(err).toBeInstanceOf(OpenRouterError);
    expect(err.status).toBe(403);
    expect(err.message).toBe("OpenRouter code exchange failed: HTTP 403");
    expectNoSecrets(err);
  });

  it("fails when the response has no key", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ user_id: "u1" }));
    await expect(
      createOpenRouterClient({ fetch }).exchangeCode({ code: "c", codeVerifier: "v" }),
    ).rejects.toThrow("the response had no key");
  });
});

describe("keyInfo", () => {
  it("sends the key as a bearer token and returns only the allowed fields", async () => {
    const fetch = vi.fn().mockResolvedValue(
      jsonResponse({
        data: {
          label: "Homepost",
          usage: 1.5,
          limit: 10,
          limit_remaining: 8.5,
          is_free_tier: false,
          is_provisioning_key: false,
          rate_limit: { requests: 10, interval: "10s" },
          key: KEY,
        },
      }),
    );
    const info = await createOpenRouterClient({ fetch }).keyInfo(KEY);
    expect(info).toEqual({
      label: "Homepost",
      usage: 1.5,
      limit: 10,
      limit_remaining: 8.5,
      is_free_tier: false,
    });

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/key");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(init.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("does not leak the key or body on failure", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(`${BODY_SECRET} ${KEY}`, { status: 401 }));
    const err = await caught(createOpenRouterClient({ fetch }).keyInfo(KEY));
    expect(err.status).toBe(401);
    expectNoSecrets(err);
  });
});

describe("listModels", () => {
  const models = {
    data: [
      { id: "openai/gpt-6-luna", name: "GPT-6 Luna", pricing: { prompt: "0.1" } },
      { id: "anthropic/claude", name: "Claude", context_length: 200000 },
      { name: "no id" },
    ],
  };

  it("asks for structured-output models and returns id/name pairs", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse(models));
    const result = await createOpenRouterClient({ fetch }).listModels();
    expect(result).toEqual([
      { id: "openai/gpt-6-luna", name: "GPT-6 Luna" },
      { id: "anthropic/claude", name: "Claude" },
    ]);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/models?supported_parameters=structured_outputs");
    expect(init.redirect).toBe("error");
    expect(init.headers.authorization).toBeUndefined();
  });

  it("caches for an hour, then fetches again", async () => {
    let time = 1_000_000;
    const fetch = vi.fn().mockImplementation(async () => jsonResponse(models));
    const client = createOpenRouterClient({ fetch, now: () => time });

    await client.listModels();
    time += MODELS_TTL_MS - 1;
    await client.listModels();
    expect(fetch).toHaveBeenCalledTimes(1);

    time += 1;
    await client.listModels();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failure", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(BODY_SECRET, { status: 502 }))
      .mockResolvedValueOnce(jsonResponse(models));
    const client = createOpenRouterClient({ fetch });
    const err = await caught(client.listModels());
    expect(err.status).toBe(502);
    expectNoSecrets(err);
    await expect(client.listModels()).resolves.toHaveLength(2);
  });
});

describe("transport errors", () => {
  it("reports a timeout without the request details", async () => {
    const fetch = vi.fn().mockImplementation(
      (url, init) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(init.signal.reason));
        }),
    );
    const err = await caught(createOpenRouterClient({ fetch, timeoutMs: 5 }).keyInfo(KEY));
    expect(err).toBeInstanceOf(OpenRouterError);
    expect(err.message).toBe("OpenRouter key check failed: timed out");
    expect(err.status).toBeUndefined();
    expectNoSecrets(err);
  });

  it("reports a network error (including a refused redirect) without details", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError(`fetch failed for ${KEY}`));
    const err = await caught(createOpenRouterClient({ fetch }).keyInfo(KEY));
    expect(err.message).toBe("OpenRouter key check failed: network error");
    expectNoSecrets(err);
  });

  it("reports a non-JSON success body without including it", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(`<html>${BODY_SECRET}</html>`));
    const err = await caught(createOpenRouterClient({ fetch }).listModels());
    expect(err.message).toBe("OpenRouter model list failed: the response was not JSON");
    expectNoSecrets(err);
  });
});
