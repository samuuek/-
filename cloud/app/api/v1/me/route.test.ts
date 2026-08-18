import { expect, it, vi } from "vitest";

const clerk = vi.hoisted(() => ({
  auth: vi.fn(),
  clerkClient: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => clerk);

import { GET } from "./route";

it("authorizes through OAuth tokens and maps a Clerk user to the restricted projection", async () => {
  clerk.auth.mockResolvedValue({
    isAuthenticated: true,
    tokenType: "oauth_token",
    subject: "user_123",
    scopes: ["profile", "email"],
  });
  const getUser = vi.fn().mockResolvedValue({
    id: "user_123",
    firstName: "小明",
    lastName: "王",
    username: "private-name",
    primaryEmailAddress: { emailAddress: "xiaoming@example.com" },
    privateMetadata: { plan: "free", hidden: "no" },
    phoneNumbers: [{ phoneNumber: "+8613800000000" }],
  });
  clerk.clerkClient.mockResolvedValue({ users: { getUser } });

  const response = await GET();

  expect(clerk.auth).toHaveBeenCalledWith({ acceptsToken: "oauth_token" });
  expect(getUser).toHaveBeenCalledWith("user_123");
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
