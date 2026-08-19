import { afterEach, describe, expect, it, vi } from "vitest";
import { createClerkBackendAdapter } from "./clerk-backend";

const responseLimit = 64 * 1024;

function pendingFetch() {
  return vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  }));
}

function oversizedResponse(): Response {
  return new Response(JSON.stringify({ padding: "x".repeat(responseLimit) }), {
    headers: { "Content-Type": "application/json" },
  });
}

function adapter(fetch: typeof globalThis.fetch) {
  return createClerkBackendAdapter({
    fetch,
    secretKey: "test-key-not-real",
  });
}

afterEach(() => vi.useRealTimers());

describe("createClerkBackendAdapter", () => {
  it("aborts the exact Clerk get-user request after its 10-second deadline", async () => {
    vi.useFakeTimers();
    const fetch = pendingFetch();
    const request = adapter(fetch).getUser("user_123");

    expect(fetch).toHaveBeenCalledWith("https://api.clerk.com/v1/users/user_123", expect.objectContaining({
      method: "GET",
      signal: expect.any(AbortSignal),
      redirect: "error",
    }));

    const failure = expect(request).rejects.toThrow("Clerk request timed out");
    await vi.advanceTimersByTimeAsync(10_000);
    await failure;
  });

  it("rejects a Clerk get-user response over 64 KiB before parsing it", async () => {
    const fetch = vi.fn().mockResolvedValue(oversizedResponse());

    await expect(adapter(fetch).getUser("user_123")).rejects.toThrow("Clerk response exceeds 64 KiB");
  });

  it("ignores an untrusted runtime API URL override", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const config = {
      fetch,
      secretKey: "test-key-not-real",
      apiUrl: "http://127.0.0.1:8080",
    };

    await adapterFrom(config).revokeToken({ oauthApplicationId: "oauthapp_123", token: "refresh-token-not-real" });

    expect(fetch).toHaveBeenCalledWith("https://api.clerk.com/v1/oauth_applications/oauthapp_123/revoke_token", expect.objectContaining({
      redirect: "error",
    }));
  });

  it("aborts the exact Clerk revoke-token request after its 10-second deadline", async () => {
    vi.useFakeTimers();
    const fetch = pendingFetch();
    const request = adapter(fetch).revokeToken({
      oauthApplicationId: "oauthapp_123",
      token: "refresh-token-not-real",
    });

    expect(fetch).toHaveBeenCalledWith("https://api.clerk.com/v1/oauth_applications/oauthapp_123/revoke_token", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ token: "refresh-token-not-real" }),
      signal: expect.any(AbortSignal),
      redirect: "error",
    }));

    const failure = expect(request).rejects.toThrow("Clerk request timed out");
    await vi.advanceTimersByTimeAsync(10_000);
    await failure;
  });

  it("rejects a Clerk revoke-token response over 64 KiB before parsing it", async () => {
    const fetch = vi.fn().mockResolvedValue(oversizedResponse());

    await expect(adapter(fetch).revokeToken({
      oauthApplicationId: "oauthapp_123",
      token: "refresh-token-not-real",
    })).rejects.toThrow("Clerk response exceeds 64 KiB");
  });
});

function adapterFrom(config: { fetch: typeof globalThis.fetch; secretKey: string; apiUrl: string }) {
  return createClerkBackendAdapter(config);
}
