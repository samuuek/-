import { describe, expect, it } from "vitest";

import { SYNTHETIC_FIXTURE_VIDEOS } from "../../../tests/fixtures/videos.js";
import {
  InMemoryFavoritesRepository,
  InMemorySearchEventRepository
} from "../../../tests/in-memory-repositories.js";
import { FavoritesService } from "./favorites-service.js";
import { hashWechatUser } from "./identity.js";
import { PrivacyService } from "./privacy-service.js";

class FakeClock {
  constructor(private currentMs: number) {}

  now() {
    return new Date(this.currentMs);
  }
}

const USER_PEPPER = "user-pepper";

function hashedUserId(openId: string) {
  return hashWechatUser(openId, USER_PEPPER);
}

describe("PrivacyService", () => {
  it("clears search history only for the requested owner", async () => {
    const repository = new InMemorySearchEventRepository();
    const service = new PrivacyService({
      favorites: new InMemoryFavoritesRepository(),
      searchEvents: repository
    });
    const userA = hashedUserId("openid-user-a");
    const userB = hashedUserId("openid-user-b");

    await repository.save({
      userId: userA,
      keywordDigest: "a".repeat(64),
      page: 1,
      status: "succeeded",
      resultCount: 10,
      durationMs: 123,
      dataMode: "fixture",
      createdAt: "2026-08-20T00:00:00.000Z"
    });
    await repository.save({
      userId: userB,
      keywordDigest: "b".repeat(64),
      page: 2,
      status: "failed",
      resultCount: 0,
      durationMs: 456,
      dataMode: "fixture",
      createdAt: "2026-08-20T00:01:00.000Z"
    });

    await expect(service.clearSearches(userA)).resolves.toEqual({ cleared: true });

    expect(repository.list()).toEqual([
      {
        userId: userB,
        keywordDigest: "b".repeat(64),
        page: 2,
        status: "failed",
        resultCount: 0,
        durationMs: 456,
        dataMode: "fixture",
        createdAt: "2026-08-20T00:01:00.000Z"
      }
    ]);
  });

  it("clears favorites only for the requested owner", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    let sequence = 0;
    const favorites = new InMemoryFavoritesRepository();
    const favoritesService = new FavoritesService({
      favorites,
      clock,
      createId: () => `favorite-${++sequence}`
    });
    const privacy = new PrivacyService({
      favorites,
      searchEvents: new InMemorySearchEventRepository()
    });
    const userA = hashedUserId("openid-user-a");
    const userB = hashedUserId("openid-user-b");

    await favoritesService.add(userA, { video: SYNTHETIC_FIXTURE_VIDEOS[0]! });
    await favoritesService.add(userB, { video: SYNTHETIC_FIXTURE_VIDEOS[1]! });

    await expect(privacy.clearFavorites(userA)).resolves.toEqual({ cleared: true });

    expect((await favoritesService.list(userA, { page: 1 })).items).toEqual([]);
    expect((await favoritesService.list(userB, { page: 1 })).items.map((item) => item.contentId)).toEqual([
      SYNTHETIC_FIXTURE_VIDEOS[1]!.contentId
    ]);
  });
});
