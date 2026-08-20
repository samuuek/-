import { createHmac } from "node:crypto";

export type HashedUserId = string & { readonly __brand: "HashedUserId" };

const HASHED_USER_ID_PATTERN = /^[a-f0-9]{64}$/;

export function hashWechatUser(openId: string, pepper: string) {
  if (pepper.trim().length === 0) {
    throw new Error("WECHAT_USER_PEPPER must be set");
  }

  return parseHashedUserId(createHmac("sha256", pepper).update(openId, "utf8").digest("hex"));
}

export function parseHashedUserId(value: string) {
  if (!HASHED_USER_ID_PATTERN.test(value)) {
    throw new Error("Expected a hashed user id");
  }

  return value as HashedUserId;
}
