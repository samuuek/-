import { describe, expect, expectTypeOf, it } from "vitest";

import {
  cloudAccountProfileSchema,
  type CloudAccountProfile,
  type CloudAccountPublicConfig,
  type CloudAccountStatus,
} from "./cloud-account-contract";

describe("cloud account contract", () => {
  it("exposes only the six account lifecycle statuses", () => {
    expectTypeOf<CloudAccountStatus>().toEqualTypeOf<
      | "signed-out"
      | "authorizing"
      | "authenticated"
      | "offline-cached"
      | "expired"
      | "unavailable"
    >();
  });

  it("keeps the public profile and configuration shapes stable for downstream consumers", () => {
    expectTypeOf<CloudAccountProfile>().toEqualTypeOf<{
      id: string;
      displayName: string;
      maskedEmail: string;
      plan: "free";
      capabilities: ["cloudAccountV1"];
      updatedAt: string;
    }>();
    expectTypeOf<CloudAccountPublicConfig>().toEqualTypeOf<{
      schemaVersion: 1;
      apiBaseUrl: string;
      issuer: string;
      authorizationEndpoint: string;
      tokenEndpoint: string;
      clientId: string;
      redirectUri: "video-inspiration-radar://oauth/callback";
    }>();
  });

  it("rejects unknown profile fields instead of silently widening the renderer contract", () => {
    expect(cloudAccountProfileSchema.safeParse({
      id: "user_123",
      displayName: "王小明",
      maskedEmail: "x***g@example.com",
      plan: "free",
      capabilities: ["cloudAccountV1"],
      updatedAt: "2026-08-18T00:00:00.000Z",
      rawEmail: "xiaoming@example.com",
    }).success).toBe(false);
  });
});
