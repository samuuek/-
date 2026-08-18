import { describe, expect, it, vi } from "vitest";
import { createLogoutHandler } from "./logout-handler";
import type { OAuthIdentity } from "./me-handler";

function identity(overrides: Partial<OAuthIdentity> = {}): OAuthIdentity {
  return {
    isAuthenticated: true,
    tokenType: "oauth_token",
    userId: "user_123",
    scopes: ["profile", "email"],
    ...overrides,
  };
}

function request(body: unknown): Request {
  return new Request("https://cloud.test/api/v1/logout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function expectJson(response: Promise<Response>, status: number, body: unknown) {
  const result = await response;
  expect(result.status).toBe(status);
  expect(await result.json()).toEqual(body);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(result.headers.get("Referrer-Policy")).toBe("no-referrer");
}

describe("createLogoutHandler", () => {
  it("revokes an OAuth refresh token and returns no content", async () => {
    const revokeToken = vi.fn().mockResolvedValue(undefined);
    const handler = createLogoutHandler({ authenticate: async () => identity(), revokeToken });

    const response = await handler(request({ refreshToken: "sensitive-refresh-token" }));

    expect(response.status).toBe(204);
    expect(revokeToken).toHaveBeenCalledWith("sensitive-refresh-token");
    expect(await response.text()).toBe("");
  });

  it("rejects unauthenticated and non-OAuth callers", async () => {
    await expectJson(createLogoutHandler({
      authenticate: async () => identity({ isAuthenticated: false }),
      revokeToken: async () => undefined,
    })(request({ refreshToken: "sensitive-refresh-token" })), 401, { error: "unauthorized" });
  });

  it("rejects malformed and extra request fields", async () => {
    const handler = createLogoutHandler({ authenticate: async () => identity(), revokeToken: async () => undefined });

    await expectJson(handler(request("not-json")), 400, { error: "invalid-request" });
    await expectJson(handler(request({ refreshToken: "sensitive-refresh-token", extra: true })), 400, {
      error: "invalid-request",
    });
  });

  it("rejects request bodies larger than 8 KiB", async () => {
    const handler = createLogoutHandler({ authenticate: async () => identity(), revokeToken: async () => undefined });

    await expectJson(handler(request({ refreshToken: "x".repeat(8_192) })), 400, { error: "invalid-request" });
  });

  it("returns a fixed response without exposing the refresh token when revocation fails", async () => {
    const token = "sensitive-refresh-token";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handler = createLogoutHandler({
      authenticate: async () => identity(),
      revokeToken: async () => {
        throw new Error(`Clerk rejected ${token}`);
      },
    });

    const response = await handler(request({ refreshToken: token }));
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(body).toBe(JSON.stringify({ error: "logout-unavailable" }));
    expect(body).not.toContain(token);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
