import { describe, expect, it } from "vitest";
import { accountResponseV1Schema, buildAccountResponse } from "./account-contract";

describe("buildAccountResponse", () => {
  it("derives the complete schema-v1 account response", () => {
    expect(buildAccountResponse({
      id: "user_123",
      firstName: "小明",
      lastName: "王",
      username: null,
      primaryEmail: "xiaoming@example.com",
      privateMetadata: { plan: "free" },
    }, new Date("2026-08-18T00:00:00.000Z"))).toEqual({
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
  });

  it("masks one-character local parts", () => {
    expect(buildAccountResponse({
      id: "user_456",
      firstName: null,
      lastName: null,
      username: "tester",
      primaryEmail: "x@example.com",
      privateMetadata: {},
    }, new Date("2026-08-18T00:00:00.000Z")).account.maskedEmail).toBe("*@example.com");
  });

  it("uses 用户 when all display-name sources are missing", () => {
    expect(buildAccountResponse({
      id: "user_789",
      firstName: null,
      lastName: null,
      username: null,
      primaryEmail: "person@example.com",
      privateMetadata: {},
    }, new Date("2026-08-18T00:00:00.000Z")).account.displayName).toBe("用户");
  });

  it("falls back to free for an unregistered plan", () => {
    expect(buildAccountResponse({
      id: "user_abc",
      firstName: "A",
      lastName: null,
      username: null,
      primaryEmail: "a@example.com",
      privateMetadata: { plan: "pro" },
    }, new Date("2026-08-18T00:00:00.000Z")).account.plan).toBe("free");
  });

  it("rejects response objects with extra fields", () => {
    expect(accountResponseV1Schema.safeParse({
      schemaVersion: 1,
      account: {
        id: "user_123",
        displayName: "小明",
        maskedEmail: "x******g@example.com",
        plan: "free",
        capabilities: ["cloudAccountV1"],
        updatedAt: "2026-08-18T00:00:00.000Z",
        email: "xiaoming@example.com",
      },
    }).success).toBe(false);
  });
});
