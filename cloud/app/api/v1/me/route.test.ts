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

import { GET } from "./route";

it("authorizes through OAuth tokens and maps a Clerk user to the restricted projection", async () => {
  process.env.CLERK_SECRET_KEY = "test-key-not-real";
  clerk.auth.mockResolvedValue({
    isAuthenticated: true,
    tokenType: "oauth_token",
    subject: "user_123",
    scopes: ["profile", "email"],
  });
  backend.getUser.mockResolvedValue({
    id: "user_123",
    first_name: "小明",
    last_name: "王",
    username: "private-name",
    primary_email_address_id: "email_123",
    email_addresses: [{ id: "email_123", email_address: "xiaoming@example.com" }],
    private_metadata: { plan: "free", hidden: "no" },
    phone_numbers: [{ phone_number: "+8613800000000" }],
  });
  backend.createClerkBackendAdapter.mockReturnValue(backend);

  const response = await GET();

  expect(clerk.auth).toHaveBeenCalledWith({ acceptsToken: "oauth_token" });
  expect(backend.createClerkBackendAdapter).toHaveBeenCalledWith({
    fetch: globalThis.fetch,
    secretKey: "test-key-not-real",
  });
  expect(backend.getUser).toHaveBeenCalledWith("user_123");
  expect(await response.json()).toEqual({
    schemaVersion: 1,
    account: {
      id: "user_123",
      displayName: "王 小明",
      maskedEmail: "x******g@example.com",
      plan: "free",
      capabilities: ["cloudAccountV1"],
      updatedAt: expect.any(String),
    },
  });
});
