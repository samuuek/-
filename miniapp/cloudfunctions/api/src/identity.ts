import { createHmac } from "node:crypto";

export function hashWechatUser(openId: string, pepper: string) {
  if (pepper.trim().length === 0) {
    throw new Error("WECHAT_USER_PEPPER must be set");
  }

  return createHmac("sha256", pepper).update(openId, "utf8").digest("hex");
}
