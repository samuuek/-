import { expect, it, vi } from "vitest";

const clerk = vi.hoisted(() => ({
  auth: vi.fn(),
}));
const backend = vi.hoisted(() => ({
  getUser: vi.fn(),
  revokeToken: vi.fn(),
  createClerkBackendAdapter: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => clerk);
vi.mock("../../../../src/clerk-backend", () => ({
  createClerkBackendAdapter: backend.createClerkBackendAdapter,
}));

import { POST } from "./route";

it("uses the configured OAuth application to revoke a refresh token", async () => {
  process.env.CLERK_SECRET_KEY = "test-key-not-real";
  process.env.CLERK_OAUTH_APPLICATION_ID = "oauthapp_123";
  clerk.auth.mockResolvedValue({
    isAuthenticated: true,
    tokenType: "oauth_token",
    subject: "user_123",
    scopes: ["profile", "email"],
  });
  backend.revokeToken.mockResolvedValue(undefined);
  backend.createClerkBackendAdapter.mockReturnValue(backend);

  const response = await POST(new Request("https://cloud.test/api/v1/logout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken: "sensitive-refresh-token" }),
  }));

  expect(response.status).toBe(204);
  expect(clerk.auth).toHaveBeenCalledWith({ acceptsToken: "oauth_token" });
  expect(backend.createClerkBackendAdapter).toHaveBeenCalledWith({
    fetch: globalThis.fetch,
    secretKey: "test-key-not-real",
  });
  expect(backend.revokeToken).toHaveBeenCalledWith({
    oauthApplicationId: "oauthapp_123",
    token: "sensitive-refresh-token",
  });
});
