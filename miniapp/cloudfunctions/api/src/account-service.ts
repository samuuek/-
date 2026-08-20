import { randomBytes } from "node:crypto";

import type { AccountStatus } from "../../../shared/domain.js";

import { hashWechatUser } from "./identity.js";
import type { AccessRequestRepository, AllowedUserRepository } from "./repositories.js";

type AccountServiceDependencies = {
  allowedUsers: AllowedUserRepository;
  accessRequests: AccessRequestRepository;
  pepper: string;
};

const REQUEST_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export class AccountService {
  private readonly dependencies: AccountServiceDependencies;

  constructor(dependencies: AccountServiceDependencies) {
    this.dependencies = { ...dependencies, pepper: dependencies.pepper.trim() };
  }

  async getStatus(openId: string): Promise<AccountStatus> {
    const pepper = this.dependencies.pepper.trim();
    if (pepper.length === 0) {
      throw new Error("WECHAT_USER_PEPPER must be set");
    }

    const userId = hashWechatUser(openId, pepper);
    const allowed = await this.dependencies.allowedUsers.has(userId);

    if (allowed) {
      return {
        authenticated: true,
        allowed: true,
        requestState: "approved",
        dataMode: "fixture"
      };
    }

    const existingRequest = await this.dependencies.accessRequests.findByUserId(userId);
    const request = existingRequest ?? (await this.dependencies.accessRequests.createPending({
      userId,
      requestCode: createRequestCode(),
      state: "pending"
    }));

    return {
      authenticated: true,
      allowed: false,
      requestState: "pending",
      requestCode: request.requestCode,
      dataMode: "fixture"
    };
  }
}

function createRequestCode() {
  const bytes = randomBytes(12);
  let requestCode = "";

  for (const value of bytes) {
    requestCode += REQUEST_CODE_ALPHABET[value % REQUEST_CODE_ALPHABET.length];
  }

  return requestCode;
}
