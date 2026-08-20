import { cloudResponseSchema, parseCloudRequest, type CloudResponse } from "../../../shared/contracts.js";

import { AccountService } from "./account-service.js";
import { FavoritesService } from "./favorites-service.js";
import { hashWechatUser } from "./identity.js";
import { PrivacyService } from "./privacy-service.js";
import { SearchService } from "./search-service.js";
import { SafeLogger } from "./safe-logger.js";

type CloudRouterDependencies = {
  accounts: AccountService;
  search: SearchService;
  favorites: FavoritesService;
  privacy: PrivacyService;
  userPepper: string;
  keywordPepper: string;
  logger: SafeLogger;
};

const PUBLIC_MESSAGES = {
  ACCESS_DENIED: "Access has not been approved",
  INVALID_REQUEST: "The request is invalid",
  NOT_FOUND: "The requested resource was not found",
  RATE_LIMITED: "Search rate limit exceeded",
  SERVICE_UNAVAILABLE: "The service is temporarily unavailable"
} as const;

export function createCloudRouter(dependencies: CloudRouterDependencies) {
  return {
    async handle(event: unknown, openId: string): Promise<CloudResponse> {
      const startedAt = Date.now();
      if (dependencies.userPepper.trim().length === 0 || dependencies.keywordPepper.trim().length === 0) {
        return respond(dependencies.logger, "internal_failure", "SERVICE_UNAVAILABLE", startedAt);
      }
      const parsed = safeParseRequest(event);

      if (!parsed) {
        return respond(dependencies.logger, "request_rejected", "INVALID_REQUEST", startedAt);
      }

      try {
        if (parsed.operation === "account/status") {
          const data = await dependencies.accounts.getStatus(openId);
          return success(dependencies.logger, parsed.operation, data, startedAt);
        }

        // Recheck approval immediately before every stateful or data-bearing operation.
        const status = await dependencies.accounts.getStatus(openId);
        if (!status.allowed) {
          return respond(dependencies.logger, "request_rejected", "ACCESS_DENIED", startedAt);
        }

        const userId = hashWechatUser(openId, dependencies.userPepper);
        switch (parsed.operation) {
          case "search/videos":
            return success(dependencies.logger, parsed.operation, await dependencies.search.search(userId, parsed.payload), startedAt);
          case "favorites/list":
            return success(dependencies.logger, parsed.operation, await dependencies.favorites.list(userId, parsed.payload), startedAt);
          case "favorites/add":
            return success(dependencies.logger, parsed.operation, await dependencies.favorites.add(userId, parsed.payload), startedAt);
          case "favorites/remove":
            return success(dependencies.logger, parsed.operation, await dependencies.favorites.remove(userId, parsed.payload), startedAt);
          case "privacy/clear-searches":
            return success(dependencies.logger, parsed.operation, await dependencies.privacy.clearSearches(userId), startedAt);
          case "privacy/clear-favorites":
            return success(dependencies.logger, parsed.operation, await dependencies.privacy.clearFavorites(userId), startedAt);
        }
      } catch (error) {
        const code = publicErrorCode(error);
        return respond(dependencies.logger, "internal_failure", code, startedAt);
      }
    }
  };
}

function safeParseRequest(event: unknown) {
  try {
    return parseCloudRequest(event);
  } catch {
    return null;
  }
}

function success(
  logger: SafeLogger,
  operation: Extract<CloudResponse, { ok: true }> ["operation"],
  data: Extract<CloudResponse, { ok: true }> ["data"],
  startedAt: number
) {
  const response = cloudResponseSchema.parse({ ok: true, operation, data });
  logger.log({ event: "request_completed", count: 1, durationMs: Date.now() - startedAt });
  return response;
}

function respond(
  logger: SafeLogger,
  event: "request_rejected" | "internal_failure",
  code: keyof typeof PUBLIC_MESSAGES,
  startedAt: number
): CloudResponse {
  logger.log({ event, code, durationMs: Date.now() - startedAt });
  return { ok: false, error: { code, message: PUBLIC_MESSAGES[code] } };
}

function publicErrorCode(error: unknown): keyof typeof PUBLIC_MESSAGES {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "RATE_LIMITED" || code === "NOT_FOUND") return code;
  }

  return "SERVICE_UNAVAILABLE";
}
