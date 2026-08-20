import { describe, expect, it } from "vitest";

import { InMemoryAccessRequestRepository, InMemoryAllowedUserRepository } from "../../../tests/in-memory-repositories.js";
import { AccountService } from "./account-service.js";
import { hashWechatUser, parseHashedUserId } from "./identity.js";

describe("hashWechatUser", () => {
  it("returns a stable sha256 hmac digest without exposing the openid", () => {
    const digest = hashWechatUser("openid-a", "server-pepper");

    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).toBe(hashWechatUser("openid-a", "server-pepper"));
    expect(digest).not.toContain("openid-a");
  });

  it("accepts only lowercase sha256 hex digests when parsing stored user ids", () => {
    const digest = hashWechatUser("openid-a", "server-pepper");

    expect(parseHashedUserId(digest)).toBe(digest);
    expect(() => parseHashedUserId("openid-a")).toThrow(/hashed user id/i);
    expect(() => parseHashedUserId(digest.toUpperCase())).toThrow(/hashed user id/i);
  });
});

describe("AccountService.getStatus", () => {
  it("fails closed when the wechat user pepper is missing", async () => {
    const service = new AccountService({
      allowedUsers: new InMemoryAllowedUserRepository(),
      accessRequests: new InMemoryAccessRequestRepository(),
      pepper: ""
    });

    await expect(service.getStatus("openid-a")).rejects.toThrow(/WECHAT_USER_PEPPER/);
  });

  it("returns an approved fixture account for allowlisted users", async () => {
    const allowedUsers = new InMemoryAllowedUserRepository();
    const accessRequests = new InMemoryAccessRequestRepository();
    const pepper = "server-pepper";
    const service = new AccountService({
      allowedUsers,
      accessRequests,
      pepper
    });

    await allowedUsers.add(hashWechatUser("openid-admin", pepper));

    await expect(service.getStatus("openid-admin")).resolves.toMatchObject({
      authenticated: true,
      allowed: true,
      requestState: "approved",
      dataMode: "fixture"
    });
  });

  it("creates one pending access request for a new user and reuses its request code", async () => {
    const allowedUsers = new InMemoryAllowedUserRepository();
    const accessRequests = new InMemoryAccessRequestRepository();
    const pepper = "server-pepper";
    const service = new AccountService({
      allowedUsers,
      accessRequests,
      pepper
    });

    const firstStatus = await service.getStatus("openid-a");
    const secondStatus = await service.getStatus("openid-a");

    expect(firstStatus).toMatchObject({
      authenticated: true,
      allowed: false,
      requestState: "pending",
      dataMode: "fixture"
    });
    expect(firstStatus.requestCode).toMatch(/^[A-Z0-9]{12}$/);
    expect(secondStatus.requestCode).toBe(firstStatus.requestCode);
    expect(accessRequests.list()).toHaveLength(1);
    expect(accessRequests.list()[0]?.userId).toMatch(/^[a-f0-9]{64}$/);
    expect(accessRequests.list()[0]?.userId).not.toBe("openid-a");
  });

  it("does not expose approved status from a polluted request record when the user is not allowlisted", async () => {
    const allowedUsers = new InMemoryAllowedUserRepository();
    const accessRequests = new InMemoryAccessRequestRepository();
    const pepper = "server-pepper";
    const service = new AccountService({
      allowedUsers,
      accessRequests,
      pepper
    });

    await accessRequests.seed({
      userId: hashWechatUser("openid-polluted", pepper),
      requestCode: "POLLUTED1234",
      state: "approved"
    });

    await expect(service.getStatus("openid-polluted")).resolves.toMatchObject({
      authenticated: true,
      allowed: false,
      requestState: "pending",
      requestCode: "POLLUTED1234",
      dataMode: "fixture"
    });
  });
});
