import { describe, expect, it } from "vitest";

import { SYNTHETIC_FIXTURE_VIDEOS } from "../../../tests/fixtures/videos.js";
import {
  InMemoryAccessRequestRepository,
  InMemoryAllowedUserRepository,
  InMemoryFavoritesRepository,
  InMemorySearchEventRepository,
  InMemorySearchRateLimitRepository
} from "../../../tests/in-memory-repositories.js";
import { AccountService } from "./account-service.js";
import { FavoritesService } from "./favorites-service.js";
import { FixtureSearchAdapter } from "./fixture-search-adapter.js";
import { hashWechatUser } from "./identity.js";
import { PrivacyService } from "./privacy-service.js";
import { createCloudRouter } from "./router.js";
import { SearchService } from "./search-service.js";
import { SafeLogger } from "./safe-logger.js";

class FakeClock {
  now() {
    return new Date("2026-08-20T00:00:00.000Z");
  }
}

function createRouter(options: { keywordPepper?: string; userPepper?: string; searchEnabled?: boolean; configAvailable?: boolean } = {}) {
  const clock = new FakeClock();
  const allowedUsers = new InMemoryAllowedUserRepository();
  const accessRequests = new InMemoryAccessRequestRepository();
  const favorites = new InMemoryFavoritesRepository();
  const events = new InMemorySearchEventRepository();
  const pepper = options.userPepper ?? "user-pepper";
  const userPepper = pepper.trim();
  const keywordPepper = (options.keywordPepper ?? "keyword-pepper").trim();
  const logs: unknown[] = [];
  const logger = new SafeLogger({ async write(record) { logs.push(record); } });
  const accounts = new AccountService({ allowedUsers, accessRequests, pepper: userPepper });
  let configReads = 0;

  return {
    allowedUsers,
    logger,
    logs,
    configReads: () => configReads,
    router: createCloudRouter({
      accounts,
      search: new SearchService({
        adapter: new FixtureSearchAdapter(),
        events,
        rateLimits: new InMemorySearchRateLimitRepository({ clock }),
        keywordPepper: "keyword-pepper",
        clock
      }),
      favorites: new FavoritesService({ favorites, clock, createId: () => "favorite-1" }),
      privacy: new PrivacyService({ favorites, searchEvents: events }),
      userPepper,
      keywordPepper,
      serviceConfig: {
        async getRuntime() {
          configReads += 1;
          if (options.configAvailable === false) throw new Error("missing");
          return { dataMode: "fixture" as const, apiVersion: "v1" as const, searchEnabled: options.searchEnabled ?? true };
        }
      },
      logger
    })
  };
}

describe("createCloudRouter", () => {
  it("denies protected requests after creating only a pending access request", async () => {
    const { router } = createRouter();

    await expect(
      router.handle({ operation: "search/videos", payload: { keyword: "穿搭", page: 1 } }, "blocked-openid")
    ).resolves.toMatchObject({ ok: false, error: { code: "ACCESS_DENIED" } });
  });

  it("rejects unknown and extra request fields before any service can run", async () => {
    const { router, allowedUsers } = createRouter();
    await allowedUsers.add(hashWechatUser("allowed-openid", "user-pepper"));

    await expect(router.handle({ operation: "unknown", payload: {} }, "allowed-openid")).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_REQUEST" }
    });
    await expect(
      router.handle(
        { operation: "favorites/list", payload: { page: 1 }, extra: true },
        "allowed-openid"
      )
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
  });

  it("returns fixture search data for an allowed user without placing identity data in safe logs", async () => {
    const { router, allowedUsers, logs } = createRouter();
    await allowedUsers.add(hashWechatUser("allowed-openid", "user-pepper"));

    await expect(
      router.handle({ operation: "search/videos", payload: { keyword: "穿搭", page: 1 } }, "allowed-openid")
    ).resolves.toMatchObject({ ok: true, operation: "search/videos", data: { dataMode: "fixture" } });

    expect(JSON.stringify(logs)).not.toMatch(/openid|token|secret/i);
  });

  it("runs favorites through the authenticated hashed-user boundary", async () => {
    const { router, allowedUsers } = createRouter();
    await allowedUsers.add(hashWechatUser("allowed-openid", "user-pepper"));

    await expect(
      router.handle(
        { operation: "favorites/add", payload: { video: SYNTHETIC_FIXTURE_VIDEOS[0]! } },
        "allowed-openid"
      )
    ).resolves.toMatchObject({ ok: true, operation: "favorites/add", data: { contentId: "synthetic-fixture-v2026-08-20-001" } });
  });

  it("fails closed for every operation when the search keyword pepper is missing", async () => {
    const { router, allowedUsers } = createRouter({ keywordPepper: "   " });
    await allowedUsers.add(hashWechatUser("allowed-openid", "user-pepper"));

    await expect(router.handle({ operation: "favorites/list", payload: { page: 1 } }, "allowed-openid")).resolves.toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" }
    });
  });

  it("uses one trimmed pepper for allowlist status and the protected user owner", async () => {
    const { router, allowedUsers } = createRouter({ userPepper: "  user-pepper  " });
    await allowedUsers.add(hashWechatUser("allowed-openid", "user-pepper"));

    await expect(router.handle({ operation: "favorites/list", payload: { page: 1 } }, "allowed-openid")).resolves.toMatchObject({
      ok: true,
      operation: "favorites/list"
    });
  });

  it("fails closed when runtime service configuration is unavailable", async () => {
    const { router } = createRouter({ configAvailable: false });

    await expect(router.handle({ operation: "account/status", payload: {} }, "openid-a")).resolves.toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" }
    });
  });

  it("does not run fixture search when service configuration disables search", async () => {
    const { router, allowedUsers } = createRouter({ searchEnabled: false });
    await allowedUsers.add(hashWechatUser("allowed-openid", "user-pepper"));

    await expect(
      router.handle({ operation: "search/videos", payload: { keyword: "穿搭", page: 1 } }, "allowed-openid")
    ).resolves.toMatchObject({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
  });

  it("re-reads runtime configuration for every valid router operation", async () => {
    const { router, allowedUsers, configReads } = createRouter();
    await allowedUsers.add(hashWechatUser("allowed-openid", "user-pepper"));
    await router.handle({ operation: "account/status", payload: {} }, "allowed-openid");
    await router.handle({ operation: "favorites/list", payload: { page: 1 } }, "allowed-openid");
    expect(configReads()).toBe(2);
  });
});
