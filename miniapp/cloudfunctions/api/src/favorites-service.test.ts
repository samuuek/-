import { describe, expect, it } from "vitest";

import { SYNTHETIC_FIXTURE_VIDEOS } from "../../../tests/fixtures/videos.js";
import { InMemoryFavoritesRepository } from "../../../tests/in-memory-repositories.js";
import { hashWechatUser } from "./identity.js";
import { FavoritesService } from "./favorites-service.js";

class FakeClock {
  constructor(private currentMs: number) {}

  now() {
    return new Date(this.currentMs);
  }

  advanceMs(durationMs: number) {
    this.currentMs += durationMs;
  }
}

class FakeFavoriteIdFactory {
  private sequence = 0;

  next() {
    this.sequence += 1;
    return `favorite-${String(this.sequence).padStart(2, "0")}`;
  }
}

const USER_PEPPER = "user-pepper";

function hashedUserId(openId: string) {
  return hashWechatUser(openId, USER_PEPPER);
}

function createVideo(index: number, overrides: Partial<(typeof SYNTHETIC_FIXTURE_VIDEOS)[number]> = {}) {
  const baseVideo = SYNTHETIC_FIXTURE_VIDEOS[index]!;

  return {
    ...baseVideo,
    ...overrides,
    metrics: overrides.metrics ?? baseVideo.metrics
  };
}

describe("FavoritesService", () => {
  it("delegates owner-scoped page windows to the repository instead of loading all favorites", async () => {
    const userId = hashedUserId("openid-user-a");
    const calls: unknown[] = [];
    const service = new FavoritesService({
      favorites: {
        async listPageByUserId(input: unknown) {
          calls.push(input);
          return [];
        }
      } as never,
      clock: new FakeClock(Date.parse("2026-08-20T00:00:00.000Z")),
      createId: () => "favorite-unused"
    });

    await expect(service.list(userId, { page: 3 })).resolves.toEqual({
      items: [],
      page: 3,
      hasMore: false
    });
    expect(calls).toEqual([{ userId, skip: 20, limit: 11 }]);
  });

  it("returns the existing favorite for duplicate adds without changing the original savedAt", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const idFactory = new FakeFavoriteIdFactory();
    const repository = new InMemoryFavoritesRepository();
    const service = new FavoritesService({
      favorites: repository,
      clock,
      createId: () => idFactory.next()
    });
    const userId = hashedUserId("openid-user-a");
    const video = createVideo(0);

    const first = await service.add(userId, { video });

    clock.advanceMs(60_000);

    const second = await service.add(userId, { video });

    expect(second).toEqual(first);
    expect(second.id).toBe("favorite-01");
    expect(second.savedAt).toBe("2026-08-20T00:00:00.000Z");
    expect(repository.list()).toHaveLength(1);
  });

  it("returns the original record for concurrent duplicate adds by the same owner", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const idFactory = new FakeFavoriteIdFactory();
    const repository = new InMemoryFavoritesRepository();
    const service = new FavoritesService({
      favorites: repository,
      clock,
      createId: () => idFactory.next()
    });
    const userId = hashedUserId("openid-user-a");
    const video = createVideo(0);

    const [first, second] = await Promise.all([
      service.add(userId, { video }),
      service.add(userId, { video })
    ]);

    expect(first).toEqual(second);
    expect(first.id).toBe("favorite-01");
    expect(first.savedAt).toBe("2026-08-20T00:00:00.000Z");
    expect(repository.list()).toHaveLength(1);
    expect(repository.list()[0]).toMatchObject({
      userId,
      id: "favorite-01",
      savedAt: "2026-08-20T00:00:00.000Z",
      platform: video.platform,
      contentId: video.contentId
    });
  });

  it("keeps favorites isolated per owner and removes only the caller's matching record", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const idFactory = new FakeFavoriteIdFactory();
    const repository = new InMemoryFavoritesRepository();
    const service = new FavoritesService({
      favorites: repository,
      clock,
      createId: () => idFactory.next()
    });
    const userA = hashedUserId("openid-user-a");
    const userB = hashedUserId("openid-user-b");
    const sharedVideo = createVideo(1);
    const userAOnlyVideo = createVideo(2);

    await service.add(userA, { video: sharedVideo });
    clock.advanceMs(1_000);
    await service.add(userA, { video: userAOnlyVideo });
    clock.advanceMs(1_000);
    await service.add(userB, { video: sharedVideo });

    await expect(service.list(userA, { page: 1 })).resolves.toMatchObject({
      page: 1,
      hasMore: false
    });
    expect((await service.list(userA, { page: 1 })).items.map((item) => item.contentId)).toEqual([
      userAOnlyVideo.contentId,
      sharedVideo.contentId
    ]);
    expect(await service.list(userB, { page: 1 })).toEqual({
      items: [
        {
          ...sharedVideo,
          id: "favorite-03",
          savedAt: "2026-08-20T00:00:02.000Z"
        }
      ],
      page: 1,
      hasMore: false
    });

    await expect(
      service.remove(userA, {
        platform: sharedVideo.platform,
        contentId: sharedVideo.contentId
      })
    ).resolves.toEqual({ removed: true });

    expect((await service.list(userA, { page: 1 })).items.map((item) => item.contentId)).toEqual([
      userAOnlyVideo.contentId
    ]);
    expect((await service.list(userB, { page: 1 })).items.map((item) => item.contentId)).toEqual([
      sharedVideo.contentId
    ]);
  });

  it("rejects client supplied owner or extra fields instead of persisting them", async () => {
    const service = new FavoritesService({
      favorites: new InMemoryFavoritesRepository(),
      clock: new FakeClock(Date.parse("2026-08-20T00:00:00.000Z")),
      createId: () => "favorite-01"
    });
    const userId = hashedUserId("openid-user-a");

    await expect(
      service.add(userId, {
        video: {
          ...createVideo(0),
          owner: hashedUserId("openid-attacker")
        }
      } as never)
    ).rejects.toThrow();

    await expect(
      service.add(userId, {
        video: {
          ...createVideo(0),
          metrics: {
            ...createVideo(0).metrics,
            bookmarkCount: 99
          }
        }
      } as never)
    ).rejects.toThrow();

    await expect(
      service.add(userId, {
        video: {
          ...createVideo(0),
          officialUrl: "http://insecure.example/video"
        }
      } as never)
    ).rejects.toThrow();
  });

  it("returns fixed ten item pages sorted by savedAt descending with id ascending tie-breaks", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const repository = new InMemoryFavoritesRepository();
    const issuedIds = [
      "favorite-12",
      "favorite-02",
      "favorite-03",
      "favorite-04",
      "favorite-05",
      "favorite-06",
      "favorite-07",
      "favorite-08",
      "favorite-09",
      "favorite-10",
      "favorite-11"
    ];
    const service = new FavoritesService({
      favorites: repository,
      clock,
      createId: () => issuedIds.shift() ?? "favorite-overflow"
    });
    const userId = hashedUserId("openid-user-a");

    for (let index = 0; index < 11; index += 1) {
      const video = createVideo(index, {
        contentId: `video-${String(index + 1).padStart(2, "0")}`,
        title: `Fixture video ${index + 1}`,
        coverUrl: `https://synthetic-fixture.example/covers/custom-${index + 1}.jpg`,
        officialUrl: `https://synthetic-fixture.example/videos/custom-${index + 1}`
      });

      await service.add(userId, { video });

      if (index !== 0) {
        clock.advanceMs(1_000);
      }
    }

    const firstPage = await service.list(userId, { page: 1 });
    const secondPage = await service.list(userId, { page: 2 });

    expect(firstPage.items).toHaveLength(10);
    expect(firstPage.page).toBe(1);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.items.map((item) => item.id)).toEqual([
      "favorite-11",
      "favorite-10",
      "favorite-09",
      "favorite-08",
      "favorite-07",
      "favorite-06",
      "favorite-05",
      "favorite-04",
      "favorite-03",
      "favorite-02"
    ]);
    expect(secondPage).toEqual({
      items: [
        {
          ...createVideo(0, {
            contentId: "video-01",
            title: "Fixture video 1",
            coverUrl: "https://synthetic-fixture.example/covers/custom-1.jpg",
            officialUrl: "https://synthetic-fixture.example/videos/custom-1"
          }),
          id: "favorite-12",
          savedAt: "2026-08-20T00:00:00.000Z"
        }
      ],
      page: 2,
      hasMore: false
    });
  });

  it("treats removing a missing favorite as an idempotent owner-scoped success", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const idFactory = new FakeFavoriteIdFactory();
    const repository = new InMemoryFavoritesRepository();
    const service = new FavoritesService({
      favorites: repository,
      clock,
      createId: () => idFactory.next()
    });
    const userA = hashedUserId("openid-user-a");
    const userB = hashedUserId("openid-user-b");
    const video = createVideo(3);

    await service.add(userB, { video });

    await expect(
      service.remove(userA, {
        platform: video.platform,
        contentId: video.contentId
      })
    ).resolves.toEqual({ removed: true });

    expect((await service.list(userA, { page: 1 })).items).toEqual([]);
    expect((await service.list(userB, { page: 1 })).items.map((item) => item.contentId)).toEqual([video.contentId]);
  });
});
