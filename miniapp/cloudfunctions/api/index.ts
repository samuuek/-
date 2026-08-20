import cloud from "wx-server-sdk";
import { randomUUID } from "node:crypto";

import { AccountService } from "./src/account-service.js";
import { createCloudBaseRepositories, type CloudBaseDatabase } from "./src/cloudbase-adapters.js";
import { FavoritesService } from "./src/favorites-service.js";
import { FixtureSearchAdapter } from "./src/fixture-search-adapter.js";
import { PrivacyService } from "./src/privacy-service.js";
import { createCloudRouter } from "./src/router.js";
import { SearchService } from "./src/search-service.js";
import { SafeLogger } from "./src/safe-logger.js";

type CloudEntryDependencies = {
  getWXContext(): Record<string, unknown>;
  handle(event: unknown, openId: string): Promise<unknown>;
};

export function createCloudFunctionMain(dependencies: CloudEntryDependencies) {
  return async function main(event: unknown, _context: unknown) {
    try {
      const openId = dependencies.getWXContext().OPENID;
      if (typeof openId !== "string" || openId.length === 0) {
        return { ok: false, error: { code: "SERVICE_UNAVAILABLE" } };
      }
      return await dependencies.handle(event, openId);
    } catch {
      return { ok: false, error: { code: "SERVICE_UNAVAILABLE" } };
    }
  };
}

// The SDK exposes this current-environment sentinel as a symbol, while its
// declaration currently restricts `env` to strings.
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV as never });

const database = cloud.database() as unknown as CloudBaseDatabase;
const repositories = createCloudBaseRepositories({ database });
const userPepper = (process.env.WECHAT_USER_PEPPER ?? "").trim();
const keywordPepper = (process.env.SEARCH_KEYWORD_PEPPER ?? "").trim();
const accounts = new AccountService({
  allowedUsers: repositories.allowedUsers,
  accessRequests: repositories.accessRequests,
  pepper: userPepper
});
const search = new SearchService({
  adapter: new FixtureSearchAdapter(),
  events: repositories.searchEvents,
  rateLimits: repositories.rateLimits,
  keywordPepper,
  clock: { now: () => new Date() }
});
const favorites = new FavoritesService({
  favorites: repositories.favorites,
  clock: { now: () => new Date() },
  createId: () => randomUUID()
});
const router = createCloudRouter({
  accounts,
  search,
  favorites,
  privacy: new PrivacyService({ favorites: repositories.favorites, searchEvents: repositories.searchEvents }),
  userPepper,
  keywordPepper,
  serviceConfig: repositories.serviceConfig,
  logger: new SafeLogger({ async write(record) { await repositories.securityLogs.save(record); } })
});

export const main = createCloudFunctionMain({
  getWXContext: () => cloud.getWXContext(),
  handle: router.handle
});
