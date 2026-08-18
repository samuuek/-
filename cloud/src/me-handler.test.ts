import { describe, expect, it } from "vitest";
import type { ClerkUserProjection } from "./account-contract";
import { createMeHandler, type OAuthIdentity } from "./me-handler";

const fixedNow = new Date("2026-08-18T00:00:00.000Z");
const user: ClerkUserProjection = {
  id: "user_123",
  firstName: "小明",
  lastName: "王",
  username: "private-username",
  primaryEmail: "xiaoming@example.com",
  privateMetadata: { plan: "free", internalFlag: "do-not-leak" },
};

function identity(overrides: Partial<OAuthIdentity> = {}): OAuthIdentity {
  return {
    isAuthenticated: true,
    tokenType: "oauth_token",
    userId: "user_123",
    scopes: ["profile", "email"],
    ...overrides,
  };
}

function handlerFor(authenticate: () => Promise<OAuthIdentity>, getUser = async () => user) {
  return createMeHandler({ authenticate, getUser, now: () => fixedNow });
}

async function expectResponse(response: Promise<Response>, status: number, body: unknown) {
  const result = await response;
  expect(result.status).toBe(status);
  expect(await result.json()).toEqual(body);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(result.headers.get("Content-Type")).toBe("application/json");
  expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(result.headers.get("Referrer-Policy")).toBe("no-referrer");
}

describe("createMeHandler", () => {
  it("returns unauthorized when no valid OAuth identity is present", async () => {
    await expectResponse(handlerFor(async () => identity({ isAuthenticated: false, userId: null }))(), 401, {
      error: "unauthorized",
    });
  });

  it("returns unauthorized for a non-OAuth token", async () => {
    await expectResponse(handlerFor(async () => identity({ tokenType: null }))(), 401, {
      error: "unauthorized",
    });
  });

  it("returns unauthorized when profile scope is absent", async () => {
    await expectResponse(handlerFor(async () => identity({ scopes: ["email"] }))(), 401, {
      error: "unauthorized",
    });
  });

  it("returns unauthorized when email scope is absent", async () => {
    await expectResponse(handlerFor(async () => identity({ scopes: ["profile"] }))(), 401, {
      error: "unauthorized",
    });
  });

  it("returns only the schema-v1 account response for an authorized OAuth token", async () => {
    const response = await handlerFor(async () => identity())();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      schemaVersion: 1,
      account: {
        id: "user_123",
        displayName: "王 小明",
        maskedEmail: "x******g@example.com",
        plan: "free",
        capabilities: ["cloudAccountV1"],
        updatedAt: "2026-08-18T00:00:00.000Z",
      },
    });
    expect(JSON.stringify(body)).not.toContain("xiaoming@example.com");
    expect(JSON.stringify(body)).not.toContain("internalFlag");
    expect(JSON.stringify(body)).not.toContain("phoneNumbers");
  });

  it("returns account-unavailable when Clerk cannot load the user", async () => {
    await expectResponse(handlerFor(async () => identity(), async () => {
      throw new Error("Clerk unavailable");
    })(), 503, {
      error: "account-unavailable",
    });
  });
});
