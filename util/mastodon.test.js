import { describe, expect, it, vi } from "vitest";
import {
  createMastodonClient,
  normaliseInstance,
  MastodonError,
  hasMedia,
  SCOPE,
  PROFILE_SCOPES,
  LEGACY_SCOPE,
} from "./mastodon.js";
import safeFetch from "./safeFetch.js";

const INSTANCE = "https://mastodon.example";
const REDIRECT = "https://notes.example/mastodon/callback";

// A mocked Mastodon instance: answers by "METHOD /path" and records every request
function fakeInstance(routes) {
  const calls = [];
  const fetch = vi.fn(async (url, options) => {
    const { origin, pathname } = new URL(url);
    const key = `${options.method} ${pathname}`;
    calls.push({
      origin,
      key,
      url,
      ...options,
      form: Object.fromEntries(
        new URLSearchParams(typeof options.body === "string" ? options.body : ""),
      ),
    });
    const route = routes[key];
    if (!route) return new Response("{}", { status: 404 });
    const { status = 200, json } = typeof route === "function" ? route(options) : route;
    return new Response(JSON.stringify(json), { status });
  });
  return { fetch, calls };
}

function memoryApps() {
  const rows = new Map();
  return {
    rows,
    findApp: vi.fn(
      async (instance, redirectUri, scopes = SCOPE) =>
        rows.get(`${instance} ${redirectUri} ${scopes}`) || null,
    ),
    saveApp: vi.fn(async ({ instance, redirectUri, scopes = SCOPE, clientId, clientSecret }) => {
      const id = `${instance} ${redirectUri} ${scopes}`;
      if (!rows.has(id)) rows.set(id, { clientId, clientSecret });
      return rows.get(id);
    }),
  };
}

describe("normaliseInstance", () => {
  it.each([
    ["mastodon.social", "https://mastodon.social"],
    ["  Mastodon.Social  ", "https://mastodon.social"],
    ["https://mastodon.social/", "https://mastodon.social"],
    ["https://mastodon.social", "https://mastodon.social"],
    ["@me@mastodon.social", "https://mastodon.social"],
    ["me@mastodon.social", "https://mastodon.social"],
    ["social.example.co.uk:8443", "https://social.example.co.uk:8443"],
    ["mastodon.social.", "https://mastodon.social"],
  ])("turns %j into %s", (input, origin) => {
    expect(normaliseInstance(input)).toBe(origin);
  });

  it.each([
    "",
    "   ",
    undefined,
    42,
    "http://mastodon.social",
    "ftp://mastodon.social",
    "javascript:alert(1)",
    "https://mastodon.social/@me",
    "https://mastodon.social/?x=1",
    "https://mastodon.social/#top",
    "https://user:pass@mastodon.social",
    "@me@other@mastodon.social",
    "@me",
    "localhost",
    "127.0.0.1",
    "[::1]",
    "https://10.0.0.1",
    "mastodon social",
    "mastodon_social.example",
    "-bad.example",
  ])("rejects %j", (input) => {
    expect(() => normaliseInstance(input)).toThrow(MastodonError);
  });
});

describe("createMastodonClient", () => {
  it("uses safeFetch unless told otherwise", async () => {
    const client = createMastodonClient();
    // A private address is refused by safeFetch before any connection is made
    await expect(client.postStatus("https://10.0.0.1", "t", "hi")).rejects.toThrow(
      /failed: blocked_address/,
    );
    expect(typeof safeFetch).toBe("function");
  });

  it("registers the app once with write:statuses and write:media, then reuses it", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /api/v1/apps": { json: { client_id: "cid", client_secret: "csecret", id: "1" } },
    });
    const apps = memoryApps();
    const client = createMastodonClient({ fetch, apps });

    const first = await client.registerApp(INSTANCE, REDIRECT);
    const second = await client.registerApp(INSTANCE, REDIRECT);

    expect(first).toEqual({ clientId: "cid", clientSecret: "csecret" });
    expect(second).toEqual(first);
    expect(calls).toHaveLength(1);
    expect(calls[0].origin).toBe(INSTANCE);
    expect(calls[0].headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(calls[0].form).toEqual({
      client_name: "Homepost",
      redirect_uris: REDIRECT,
      scopes: "write:statuses write:media",
    });
    expect(apps.saveApp).toHaveBeenCalledTimes(1);
  });

  it("asks for profile only where the instance's OAuth metadata lists it", async () => {
    const metadata = (scopes) =>
      fakeInstance({
        "GET /.well-known/oauth-authorization-server": { json: { scopes_supported: scopes } },
      }).fetch;
    const withProfile = createMastodonClient({ fetch: metadata(["read", "profile", "write"]) });
    expect(await withProfile.scopesFor(INSTANCE)).toBe("write:statuses write:media profile");
    expect(PROFILE_SCOPES).toBe("write:statuses write:media profile");
    const without = createMastodonClient({ fetch: metadata(["read", "write"]) });
    expect(await without.scopesFor(INSTANCE)).toBe("write:statuses write:media");
    // Mastodon before 4.3 has no metadata document: 404
    const old = createMastodonClient({ fetch: fakeInstance({}).fetch });
    expect(await old.scopesFor(INSTANCE)).toBe("write:statuses write:media");
    const down = createMastodonClient({ fetch: vi.fn().mockRejectedValue(new Error("down")) });
    expect(await down.scopesFor(INSTANCE)).toBe("write:statuses write:media");
  });

  it("registers a separate app for each set of scopes, with those scopes", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /api/v1/apps": { json: { client_id: "cid", client_secret: "cs" } },
    });
    const apps = memoryApps();
    const client = createMastodonClient({ fetch, apps });
    await client.registerApp(INSTANCE, REDIRECT, "write:statuses profile"); //from before photos
    await client.registerApp(INSTANCE, REDIRECT, PROFILE_SCOPES);
    await client.registerApp(INSTANCE, REDIRECT, PROFILE_SCOPES);
    expect(calls.map((c) => c.form.scopes)).toEqual([
      "write:statuses profile",
      "write:statuses write:media profile",
    ]);
    expect(apps.findApp).toHaveBeenLastCalledWith(INSTANCE, REDIRECT, PROFILE_SCOPES);
  });

  it("re-registers when the stored app's scopes lack write:media", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /api/v1/apps": { json: { client_id: "new", client_secret: "cs2" } },
    });
    const apps = memoryApps();
    // An app stored before photos were shared, with migration 008's default scopes
    const old = { clientId: "old", clientSecret: "cs1" };
    await apps.saveApp({ instance: INSTANCE, redirectUri: REDIRECT, scopes: LEGACY_SCOPE, ...old });
    const client = createMastodonClient({ fetch, apps });
    const app = await client.registerApp(INSTANCE, REDIRECT, SCOPE);
    expect(app).toEqual({ clientId: "new", clientSecret: "cs2" });
    expect(calls.map((c) => c.form.scopes)).toEqual(["write:statuses write:media"]);
    // The old app is kept for revoking tokens made with it
    expect(await apps.findApp(INSTANCE, REDIRECT, LEGACY_SCOPE)).toEqual(old);
    expect([SCOPE, PROFILE_SCOPES, LEGACY_SCOPE].map(hasMedia)).toEqual([true, true, false]);
  });

  it("asks for the given scopes when authorizing and exchanging the code", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /oauth/token": { json: { access_token: "user-token" } },
    });
    const client = createMastodonClient({ fetch });
    const url = new URL(
      client.authorizeUrl(INSTANCE, {
        clientId: "cid",
        redirectUri: REDIRECT,
        state: "s",
        scopes: PROFILE_SCOPES,
      }),
    );
    expect(url.searchParams.get("scope")).toBe("write:statuses write:media profile");
    await client.exchangeCode(INSTANCE, {
      clientId: "cid",
      clientSecret: "cs",
      redirectUri: REDIRECT,
      code: "c",
      scopes: PROFILE_SCOPES,
    });
    expect(calls[0].form.scope).toBe("write:statuses write:media profile");
  });

  it("reads the handle with the profile scope, and only checks the token without it", async () => {
    const { fetch, calls } = fakeInstance({
      "GET /api/v1/accounts/verify_credentials": { json: { id: "42", username: "me" } },
      "GET /api/v1/apps/verify_credentials": { json: { name: "Homepost" } },
    });
    const client = createMastodonClient({ fetch });
    expect(await client.accountHandle(INSTANCE, "t", PROFILE_SCOPES)).toBe("@me@mastodon.example");
    expect(await client.accountHandle(INSTANCE, "t", SCOPE)).toBe("");
    expect(calls.map((c) => c.key)).toEqual([
      "GET /api/v1/accounts/verify_credentials",
      "GET /api/v1/apps/verify_credentials",
    ]);
    expect(calls[1].headers.authorization).toBe("Bearer t");
  });

  it("fails the token check without the body", async () => {
    const { fetch } = fakeInstance({
      "GET /api/v1/apps/verify_credentials": { status: 401, json: { error: "secret detail" } },
    });
    const err = await createMastodonClient({ fetch })
      .accountHandle(INSTANCE, "t", SCOPE)
      .catch((e) => e);
    expect(err).toBeInstanceOf(MastodonError);
    expect(err.message).toBe("Mastodon token check failed: HTTP 401");
    expect(err.message).not.toContain("secret detail");
  });

  it("registers separately per redirect URI", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /api/v1/apps": { json: { client_id: "cid", client_secret: "cs" } },
    });
    const client = createMastodonClient({ fetch, apps: memoryApps() });
    await client.registerApp(INSTANCE, REDIRECT);
    await client.registerApp(INSTANCE, "https://other.example/cb");
    expect(calls).toHaveLength(2);
  });

  it("fails registration without the response body, and saves nothing", async () => {
    const { fetch } = fakeInstance({
      "POST /api/v1/apps": { status: 422, json: { error: "secret detail" } },
    });
    const apps = memoryApps();
    const client = createMastodonClient({ fetch, apps });
    const error = await client.registerApp(INSTANCE, REDIRECT).catch((e) => e);
    expect(error).toBeInstanceOf(MastodonError);
    expect(error.message).toBe("Mastodon app registration failed: HTTP 422");
    expect(error.status).toBe(422);
    expect(error.message).not.toContain("secret detail");
    expect(apps.saveApp).not.toHaveBeenCalled();
  });

  it("refuses an app response without credentials", async () => {
    const { fetch } = fakeInstance({ "POST /api/v1/apps": { json: { client_id: "cid" } } });
    const client = createMastodonClient({ fetch, apps: memoryApps() });
    await expect(client.registerApp(INSTANCE, REDIRECT)).rejects.toThrow("no client secret");
  });

  it("builds the authorize URL with the scope and state", () => {
    const client = createMastodonClient({ fetch: vi.fn() });
    const url = new URL(
      client.authorizeUrl(INSTANCE, { clientId: "cid", redirectUri: REDIRECT, state: "st4te" }),
    );
    expect(url.origin + url.pathname).toBe(`${INSTANCE}/oauth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "cid",
      redirect_uri: REDIRECT,
      scope: SCOPE,
      state: "st4te",
    });
    expect(() => client.authorizeUrl(INSTANCE, { clientId: "cid", redirectUri: REDIRECT })).toThrow(
      "state",
    );
  });

  it("exchanges the code for a token", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /oauth/token": { json: { access_token: "user-token", scope: "write:statuses" } },
    });
    const client = createMastodonClient({ fetch });
    const token = await client.exchangeCode(INSTANCE, {
      clientId: "cid",
      clientSecret: "csecret",
      redirectUri: REDIRECT,
      code: "the-code",
    });
    expect(token).toBe("user-token");
    expect(calls[0].form).toEqual({
      grant_type: "authorization_code",
      client_id: "cid",
      client_secret: "csecret",
      redirect_uri: REDIRECT,
      code: "the-code",
      scope: "write:statuses write:media",
    });
  });

  it("reports a failed token exchange without the body", async () => {
    const { fetch } = fakeInstance({
      "POST /oauth/token": { status: 400, json: { error: "invalid_grant" } },
    });
    const client = createMastodonClient({ fetch });
    await expect(
      client.exchangeCode(INSTANCE, {
        clientId: "c",
        clientSecret: "s",
        redirectUri: REDIRECT,
        code: "x",
      }),
    ).rejects.toThrow(/^Mastodon token exchange failed: HTTP 400$/);
  });

  it("verifies the account and builds its handle", async () => {
    const { fetch, calls } = fakeInstance({
      "GET /api/v1/accounts/verify_credentials": { json: { id: "42", username: "me", acct: "me" } },
    });
    const client = createMastodonClient({ fetch });
    expect(await client.verifyCredentials(INSTANCE, "user-token")).toEqual({
      id: "42",
      handle: "@me@mastodon.example",
    });
    expect(calls[0].headers.authorization).toBe("Bearer user-token");
    expect(calls[0].body).toBeUndefined();
  });

  it("posts a status with the user's token", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /api/v1/statuses": { json: { id: "1001", url: `${INSTANCE}/@me/1001` } },
    });
    const client = createMastodonClient({ fetch });
    expect(await client.postStatus(INSTANCE, "user-token", "Hello\n\nhttps://blog/x")).toEqual({
      id: "1001",
      url: `${INSTANCE}/@me/1001`,
    });
    expect(calls[0].headers.authorization).toBe("Bearer user-token");
    expect(calls[0].form).toEqual({ status: "Hello\n\nhttps://blog/x" });
  });

  it("uploads a photo as multipart with its alt text as the description", async () => {
    const { fetch, calls } = fakeInstance({
      "POST /api/v2/media": { json: { id: "55", url: `${INSTANCE}/m/55.png` } },
    });
    const client = createMastodonClient({ fetch });
    const id = await client.uploadMedia(
      INSTANCE,
      "user-token",
      { bytes: Buffer.from("png-bytes"), type: "image/png", alt: "  A cat  " },
      { deadline: Date.now() + 5000 },
    );
    expect(id).toBe("55");
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.authorization).toBe("Bearer user-token");
    expect(calls[0].headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    const form = await new Request("https://x.invalid/", {
      method: "POST",
      headers: { "content-type": calls[0].headers["content-type"] },
      body: calls[0].body,
    }).formData();
    expect(form.get("description")).toBe("A cat");
    const file = form.get("file");
    expect(file.type).toBe("image/png");
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe("png-bytes");
  });

  it("waits while the upload is processed (202), then returns its id", async () => {
    let polls = 0;
    const { fetch, calls } = fakeInstance({
      "POST /api/v2/media": { status: 202, json: { id: "56", url: null } },
      "GET /api/v1/media/56": () =>
        ++polls < 2 ? { status: 202, json: { id: "56", url: null } } : { json: { id: "56" } },
    });
    const client = createMastodonClient({ fetch });
    const id = await client.uploadMedia(
      INSTANCE,
      "t",
      { bytes: Buffer.from("x"), type: "image/jpeg", alt: "" },
      { deadline: Date.now() + 5000 },
    );
    expect(id).toBe("56");
    expect(calls.map((c) => c.key)).toEqual([
      "POST /api/v2/media",
      "GET /api/v1/media/56",
      "GET /api/v1/media/56",
    ]);
    expect(calls[1].headers.authorization).toBe("Bearer t");
  });

  it("gives up on an upload still processing at the deadline", async () => {
    const { fetch } = fakeInstance({
      "POST /api/v2/media": { status: 202, json: { id: "57", url: null } },
      "GET /api/v1/media/57": { status: 202, json: { id: "57", url: null } },
    });
    const client = createMastodonClient({ fetch });
    await expect(
      client.uploadMedia(
        INSTANCE,
        "t",
        { bytes: Buffer.from("x"), type: "image/jpeg" },
        { deadline: Date.now() + 700 },
      ),
    ).rejects.toThrow("Mastodon media upload failed: timed out");
  });

  it("reads the instance's photo limits, with Mastodon's defaults otherwise", async () => {
    const { fetch } = fakeInstance({
      "GET /api/v2/instance": {
        json: {
          configuration: {
            statuses: { max_media_attachments: 2 },
            media_attachments: { image_size_limit: 1000 },
          },
        },
      },
    });
    expect(await createMastodonClient({ fetch }).mediaLimits(INSTANCE)).toEqual({
      imageSizeLimit: 1000,
      maxAttachments: 2,
    });
    const down = createMastodonClient({ fetch: fakeInstance({}).fetch });
    expect(await down.mediaLimits(INSTANCE)).toEqual({
      imageSizeLimit: 10 * 1024 * 1024,
      maxAttachments: 4,
    });
  });

  it("reports a failed post", async () => {
    const { fetch } = fakeInstance({ "POST /api/v1/statuses": { status: 401, json: {} } });
    const client = createMastodonClient({ fetch });
    await expect(client.postStatus(INSTANCE, "bad", "hi")).rejects.toMatchObject({
      name: "MastodonError",
      status: 401,
    });
  });

  it("revokes the token", async () => {
    const { fetch, calls } = fakeInstance({ "POST /oauth/revoke": { json: {} } });
    const client = createMastodonClient({ fetch });
    await client.revokeToken(INSTANCE, {
      clientId: "cid",
      clientSecret: "cs",
      token: "user-token",
    });
    expect(calls[0].key).toBe("POST /oauth/revoke");
    expect(calls[0].form).toEqual({ client_id: "cid", client_secret: "cs", token: "user-token" });
    expect(calls[0].headers.authorization).toBeUndefined();
  });

  it("wraps network errors without leaking the token", async () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED"), { code: "timeout" });
    const fetch = vi.fn(async () => {
      throw cause;
    });
    const client = createMastodonClient({ fetch });
    const error = await client.postStatus(INSTANCE, "user-token", "hi").catch((e) => e);
    expect(error.message).toBe("Mastodon post failed: timeout");
    expect(error.message).not.toContain("user-token");
    // The constructor used to drop the cause it was given (found by the type check)
    expect(error.cause).toBe(cause);
  });

  it("leaves cause unset when there is none", () => {
    expect("cause" in new MastodonError("x", { status: 500 })).toBe(false);
  });

  it("rejects a response that is not JSON", async () => {
    const fetch = vi.fn(async () => new Response("<html>", { status: 200 }));
    const client = createMastodonClient({ fetch });
    await expect(client.verifyCredentials(INSTANCE, "t")).rejects.toThrow("not JSON");
  });
});
