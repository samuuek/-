import { afterEach, describe, expect, it, vi } from "vitest";

import type { CloudAccountPublicConfig } from "./cloud-account-contract";
import {
  CloudHttpClient,
  CloudHttpClientError,
  UnsafeCloudEndpointError,
} from "./cloud-http-client";

const config: CloudAccountPublicConfig = {
  schemaVersion: 1,
  apiBaseUrl: "https://cloud.example.com",
  issuer: "https://accounts.example.com",
  authorizationEndpoint: "https://accounts.example.com/oauth/authorize",
  tokenEndpoint: "https://accounts.example.com/oauth/token",
  clientId: "client_public_123",
  redirectUri: "video-inspiration-radar://oauth/callback",
};

const tokenPayload = {
  access_token: "access-token-value",
  refresh_token: "refresh-token-value",
  expires_in: 3600,
  token_type: "Bearer",
};

const profilePayload = {
  schemaVersion: 1,
  account: {
    id: "user_123",
    displayName: "王小明",
    maskedEmail: "x***g@example.com",
    plan: "free",
    capabilities: ["cloudAccountV1"],
    updatedAt: "2026-08-18T00:00:00.000Z",
  },
};

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function clientWith(fetch: typeof globalThis.fetch) {
  return new CloudHttpClient({ config, fetch });
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("CloudHttpClient requests", () => {
  it("accepts Clerk's documented OAuth token response and normalizes its bearer type", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({
      access_token: "access-token-value",
      expires_in: 7_200,
      id_token: "identity-token-value",
      refresh_token: "refresh-token-value",
      scope: "openid email profile offline_access",
      token_type: "bearer",
    }));

    await expect(clientWith(fetch).exchangeCode({
      code: "authorization-code",
      verifier: "pkce-verifier",
      signal: signal(),
    })).resolves.toEqual({
      accessToken: "access-token-value",
      refreshToken: "refresh-token-value",
      expiresInSeconds: 7_200,
      tokenType: "Bearer",
    });
  });

  it("accepts a standards-compliant mixed-case bearer token type", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({
      ...tokenPayload,
      token_type: "bEaReR",
    }));

    await expect(clientWith(fetch).refresh({
      refreshToken: "old-refresh-token",
      signal: signal(),
    })).resolves.toMatchObject({ tokenType: "Bearer" });
  });

  it("rejects a non-Bearer token type", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({
      ...tokenPayload,
      token_type: "MAC",
    }));

    await expect(clientWith(fetch).refresh({
      refreshToken: "old-refresh-token",
      signal: signal(),
    })).rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("exchanges an authorization code with an exact form body", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse(tokenPayload));

    await expect(clientWith(fetch).exchangeCode({
      code: "authorization-code",
      verifier: "pkce-verifier",
      signal: signal(),
    })).resolves.toEqual({
      accessToken: "access-token-value",
      refreshToken: "refresh-token-value",
      expiresInSeconds: 3600,
      tokenType: "Bearer",
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("https://accounts.example.com/oauth/token", {
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=authorization_code&client_id=client_public_123&code=authorization-code&redirect_uri=video-inspiration-radar%3A%2F%2Foauth%2Fcallback&code_verifier=pkce-verifier",
      signal: expect.any(AbortSignal),
    });
  });

  it("refreshes with the exact OAuth form body", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse(tokenPayload));

    await clientWith(fetch).refresh({ refreshToken: "old-refresh-token", signal: signal() });

    expect(fetch).toHaveBeenCalledWith("https://accounts.example.com/oauth/token", {
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=refresh_token&client_id=client_public_123&refresh_token=old-refresh-token",
      signal: expect.any(AbortSignal),
    });
  });

  it("revokes through the Vercel logout route with strict JSON and Bearer authorization", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    await expect(clientWith(fetch).revoke({
      accessToken: "access-token-value",
      refreshToken: "refresh-token-value",
      signal: signal(),
    })).resolves.toBeUndefined();

    expect(fetch).toHaveBeenCalledWith("https://cloud.example.com/api/v1/logout", {
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: "Bearer access-token-value",
        "content-type": "application/json",
      },
      body: JSON.stringify({ refreshToken: "refresh-token-value" }),
      signal: expect.any(AbortSignal),
    });
    expect(fetch.mock.calls[0]?.[0]).not.toContain("clerk");
  });

  it("gets and unwraps the strict profile from /api/v1/me", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse(profilePayload));

    await expect(clientWith(fetch).getProfile({
      accessToken: "access-token-value",
      signal: signal(),
    })).resolves.toEqual(profilePayload.account);
    expect(fetch).toHaveBeenCalledWith("https://cloud.example.com/api/v1/me", {
      method: "GET",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: "Bearer access-token-value",
      },
      signal: expect.any(AbortSignal),
    });
  });
});

describe("CloudHttpClient endpoint policy", () => {
  it.each([
    "http://cloud.example.com",
    "https://user:password@cloud.example.com",
    "https://cloud.example.com:8443",
    "https://cloud.example.com?tenant=other",
    "https://cloud.example.com/#fragment",
    "https://cloud.example.com/runtime-path",
    "https://127.0.0.1",
    "https://[::1]",
  ])("rejects an unsafe API base URL: %s", (apiBaseUrl) => {
    expect(() => new CloudHttpClient({
      config: { ...config, apiBaseUrl },
      fetch: vi.fn(),
    })).toThrow(UnsafeCloudEndpointError);
  });

  it.each([
    "http://accounts.example.com/oauth/token",
    "https://user:password@accounts.example.com/oauth/token",
    "https://accounts.example.com:8443/oauth/token",
    "https://accounts.example.com/oauth/token?tenant=other",
    "https://127.0.0.1/oauth/token",
    "https://other.example.com/oauth/token",
  ])("rejects an unsafe token endpoint: %s", (tokenEndpoint) => {
    expect(() => new CloudHttpClient({
      config: { ...config, tokenEndpoint },
      fetch: vi.fn(),
    })).toThrow(UnsafeCloudEndpointError);
  });

  it("rejects a redirect response even when an injected fetch does not enforce redirect:error", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, {
      status: 302,
      headers: { location: "https://attacker.example/token" },
    }));

    await expect(clientWith(fetch).refresh({
      refreshToken: "secret-refresh-token",
      signal: signal(),
    })).rejects.toMatchObject({ kind: "invalid-response" });
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
  });
});

describe("CloudHttpClient bounded responses", () => {
  it("normalizes caller aborts without exposing the caller reason", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => undefined));
    const controller = new AbortController();
    const request = clientWith(fetch).getProfile({ accessToken: "secret-access-token", signal: controller.signal });

    controller.abort("secret caller reason");

    await expect(request).rejects.toMatchObject({
      name: "CloudHttpClientError",
      kind: "aborted",
      message: "Cloud request was cancelled",
    });
  });

  it("enforces one absolute 10-second timeout even when fetch ignores abort", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => undefined));
    const request = clientWith(fetch).getProfile({ accessToken: "secret-access-token", signal: signal() });
    const rejection = expect(request).rejects.toMatchObject({ kind: "timeout" });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);

    await rejection;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the absolute deadline active while a response body stalls", async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({ start() {} });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const request = clientWith(fetch).getProfile({ accessToken: "secret-access-token", signal: signal() });
    const rejection = expect(request).rejects.toMatchObject({ kind: "timeout" });

    await vi.advanceTimersByTimeAsync(10_000);

    await rejection;
  });

  it("clears its request timeout after a successful response", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse(profilePayload));

    await clientWith(fetch).getProfile({ accessToken: "access-token", signal: signal() });

    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a non-JSON content type", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify(profilePayload), {
      status: 200,
      headers: { "content-type": "text/plain" },
    }));

    await expect(clientWith(fetch).getProfile({ accessToken: "access-token", signal: signal() }))
      .rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("rejects response bodies above 65,536 bytes", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(`"${"x".repeat(65_536)}"`, {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    await expect(clientWith(fetch).getProfile({ accessToken: "access-token", signal: signal() }))
      .rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("rejects unknown token response fields", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({
      ...tokenPayload,
      unexpected: "must-fail-closed",
    }));

    await expect(clientWith(fetch).refresh({ refreshToken: "refresh-token", signal: signal() }))
      .rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("rejects unknown profile response fields", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({
      ...profilePayload,
      unexpected: "must-fail-closed",
    }));

    await expect(clientWith(fetch).getProfile({ accessToken: "access-token", signal: signal() }))
      .rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("rejects token responses without refresh_token", async () => {
    const { refresh_token: _removed, ...withoutRefreshToken } = tokenPayload;
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse(withoutRefreshToken));

    await expect(clientWith(fetch).exchangeCode({ code: "code", verifier: "verifier", signal: signal() }))
      .rejects.toMatchObject({ kind: "invalid-response" });
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [429, "rate-limited"],
    [500, "unavailable"],
    [503, "unavailable"],
  ] as const)("maps HTTP %i to %s", async (status, kind) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({ error: "secret-server-detail" }, { status }));

    await expect(clientWith(fetch).getProfile({ accessToken: "secret-access-token", signal: signal() }))
      .rejects.toMatchObject({ kind });
  });

  it("never includes request tokens or response content in errors", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({
      access_token: "response-secret-access",
      refresh_token: "response-secret-refresh",
      token_type: "Bearer",
    }));

    try {
      await clientWith(fetch).refresh({ refreshToken: "request-secret-refresh", signal: signal() });
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(CloudHttpClientError);
      const serialized = `${(error as Error).name}:${(error as Error).message}:${JSON.stringify(error)}`;
      expect(serialized).not.toContain("request-secret-refresh");
      expect(serialized).not.toContain("response-secret-access");
      expect(serialized).not.toContain("response-secret-refresh");
    }
  });

  it("consumes a fetch rejection that arrives after timeout", async () => {
    vi.useFakeTimers();
    let rejectFetch!: (reason: unknown) => void;
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>((_resolve, reject) => {
      rejectFetch = reject;
    }));
    const request = clientWith(fetch).getProfile({ accessToken: "access-token", signal: signal() });
    const rejection = expect(request).rejects.toMatchObject({ kind: "timeout" });
    await vi.advanceTimersByTimeAsync(10_000);
    await rejection;

    rejectFetch(new Error("late secret rejection"));
    await Promise.resolve();
  });
});
