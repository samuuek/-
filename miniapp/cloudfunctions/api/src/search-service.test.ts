import { describe, expect, it } from "vitest";

import {
  InMemorySearchEventRepository,
  InMemorySearchRateLimitRepository
} from "../../../tests/in-memory-repositories.js";
import { FixtureSearchAdapter } from "./fixture-search-adapter.js";
import { hashWechatUser } from "./identity.js";
import type { SearchAdapter, SearchAdapterRequest } from "./search-adapter.js";
import { SearchService } from "./search-service.js";

class FakeClock {
  constructor(private currentMs: number) {}

  now() {
    return new Date(this.currentMs);
  }

  advanceMs(durationMs: number) {
    this.currentMs += durationMs;
  }
}

const USER_PEPPER = "user-pepper";

const supportedAdapterPageSize: SearchAdapterRequest["pageSize"] = 10;
// @ts-expect-error Search adapters must never accept a client-selected page size.
const unsupportedAdapterPageSize: SearchAdapterRequest["pageSize"] = 11;
void supportedAdapterPageSize;
void unsupportedAdapterPageSize;

function hashedUserId(openId: string) {
  return hashWechatUser(openId, USER_PEPPER);
}

describe("FixtureSearchAdapter.search", () => {
  it("returns normalized synthetic fixture pages in stable order", async () => {
    const adapter = new FixtureSearchAdapter();

    const firstPage = await adapter.search({
      keyword: "ＡＩ　穿搭",
      page: 1,
      pageSize: 10
    });
    const secondPage = await adapter.search({
      keyword: "ai 穿搭",
      page: 2,
      pageSize: 10
    });
    const thirdPage = await adapter.search({
      keyword: "AI 穿搭",
      page: 3,
      pageSize: 10
    });

    expect(firstPage).toMatchObject({
      page: 1,
      hasMore: true,
      dataMode: "fixture"
    });
    expect(firstPage.items).toHaveLength(10);
    expect(firstPage.items.map((item) => item.contentId)).toEqual([
      "synthetic-fixture-v2026-08-20-001",
      "synthetic-fixture-v2026-08-20-002",
      "synthetic-fixture-v2026-08-20-003",
      "synthetic-fixture-v2026-08-20-004",
      "synthetic-fixture-v2026-08-20-005",
      "synthetic-fixture-v2026-08-20-006",
      "synthetic-fixture-v2026-08-20-007",
      "synthetic-fixture-v2026-08-20-008",
      "synthetic-fixture-v2026-08-20-009",
      "synthetic-fixture-v2026-08-20-010"
    ]);
    expect(firstPage.items.every((item) => item.title.startsWith("SYNTHETIC FIXTURE"))).toBe(true);
    expect(firstPage.items.every((item) => item.officialUrl.startsWith("https://synthetic-fixture.example/"))).toBe(true);

    expect(secondPage).toMatchObject({
      page: 2,
      hasMore: false,
      dataMode: "fixture"
    });
    expect(secondPage.items.map((item) => item.contentId)).toEqual([
      "synthetic-fixture-v2026-08-20-011",
      "synthetic-fixture-v2026-08-20-012"
    ]);

    expect(thirdPage).toEqual({
      items: [],
      page: 3,
      hasMore: false,
      dataMode: "fixture"
    });
  });
});

describe("SearchService.search", () => {
  it("fails closed before repository side effects when the search keyword pepper is missing", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const events = new InMemorySearchEventRepository();
    const rateLimits = new InMemorySearchRateLimitRepository({ clock });
    const userId = hashedUserId("openid-user-a");
    const service = new SearchService({
      adapter: new FixtureSearchAdapter(),
      events,
      rateLimits,
      keywordPepper: "   ",
      clock
    });

    await expect(
      service.search(userId, {
        keyword: "穿搭",
        page: 1
      })
    ).rejects.toThrow(/SEARCH_KEYWORD_PEPPER/);

    expect(events.list()).toEqual([]);
    expect(rateLimits.listReservations()).toEqual([]);
  });

  it("records a successful fixture search using only hashed keyword audit data", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const events = new InMemorySearchEventRepository();
    const rateLimits = new InMemorySearchRateLimitRepository({ clock });
    const openId = "openid-user-a";
    const userId = hashedUserId(openId);
    const service = new SearchService({
      adapter: {
        async search() {
          clock.advanceMs(250);
          return new FixtureSearchAdapter().search({
            keyword: "AI 穿搭",
            page: 1,
            pageSize: 10
          });
        }
      },
      events,
      rateLimits,
      keywordPepper: "search-pepper",
      clock
    });

    const result = await service.search(userId, {
      keyword: "ＡＩ　穿搭",
      page: 1
    });

    expect(result.items).toHaveLength(10);
    expect(result.dataMode).toBe("fixture");
    expect(events.list()).toHaveLength(1);
    expect(events.list()[0]).toMatchObject({
      userId,
      page: 1,
      status: "succeeded",
      resultCount: 10,
      durationMs: 250,
      dataMode: "fixture"
    });
    expect(events.list()[0]?.userId).toMatch(/^[a-f0-9]{64}$/);
    expect(events.list()[0]?.userId).not.toBe(openId);
    expect(events.list()[0]?.keywordDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(events.list()[0]).not.toHaveProperty("keyword");
    expect(events.list()[0]).not.toHaveProperty("openId");
    expect(rateLimits.listReservations()).toHaveLength(1);
    expect(rateLimits.listReservations()[0]).toMatchObject({
      userId,
      outcome: "succeeded",
      resultCount: 10,
      dataMode: "fixture"
    });
  });

  it("returns a fixed rate limit error without reserving an extra slot", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const events = new InMemorySearchEventRepository();
    const rateLimits = new InMemorySearchRateLimitRepository({ clock });
    const userId = hashedUserId("openid-user-a");
    const service = new SearchService({
      adapter: new FixtureSearchAdapter(),
      events,
      rateLimits,
      keywordPepper: "search-pepper",
      clock
    });

    await expect(service.search(userId, { keyword: "穿搭", page: 1 })).resolves.toMatchObject({
      dataMode: "fixture"
    });
    await expect(service.search(userId, { keyword: "穿搭", page: 1 })).rejects.toMatchObject({
      code: "RATE_LIMITED"
    });

    expect(events.list()).toHaveLength(1);
    expect(rateLimits.listReservations()).toHaveLength(1);
  });

  it("records failed fixture searches and counts them toward the rolling one hour limit", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const events = new InMemorySearchEventRepository();
    const rateLimits = new InMemorySearchRateLimitRepository({ clock });
    const userId = hashedUserId("openid-user-a");
    const failingAdapter: SearchAdapter = {
      async search() {
        clock.advanceMs(75);
        throw new Error("synthetic fixture adapter failure");
      }
    };
    const service = new SearchService({
      adapter: failingAdapter,
      events,
      rateLimits,
      keywordPepper: "search-pepper",
      clock
    });

    await expect(service.search(userId, { keyword: "穿搭", page: 1 })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE"
    });

    expect(events.list()).toHaveLength(1);
    expect(events.list()[0]).toMatchObject({
      status: "failed",
      resultCount: 0,
      durationMs: 75,
      dataMode: "fixture"
    });
    expect(rateLimits.listReservations()[0]).toMatchObject({
      outcome: "failed",
      resultCount: 0,
      dataMode: "fixture"
    });
  });

  it("keeps the successful finish outcome when audit persistence fails", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const rateLimits = new InMemorySearchRateLimitRepository({ clock });
    const userId = hashedUserId("openid-user-a");
    let saveAttempts = 0;
    const events = {
      async save() {
        saveAttempts += 1;
        throw new Error("audit store unavailable");
      },
      async clearByUserId() {
        throw new Error("clearByUserId should not be called during search");
      }
    };
    const service = new SearchService({
      adapter: {
        async search() {
          clock.advanceMs(250);
          return new FixtureSearchAdapter().search({
            keyword: "AI 穿搭",
            page: 1,
            pageSize: 10
          });
        }
      },
      events,
      rateLimits,
      keywordPepper: "search-pepper",
      clock
    });

    await expect(service.search(userId, { keyword: "AI 穿搭", page: 1 })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE"
    });

    expect(saveAttempts).toBe(1);
    expect(rateLimits.listReservations()).toHaveLength(1);
    expect(rateLimits.listReservations()[0]).toMatchObject({
      userId,
      outcome: "succeeded",
      resultCount: 10
    });
  });

  it("does not perform a second finish when finishing the reservation fails", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const userId = hashedUserId("openid-user-a");
    let finishAttempts = 0;
    const rateLimits = {
      async tryStart() {
        return {
          id: "search-reservation-1",
          userId,
          startedAt: clock.now().toISOString()
        };
      },
      async finish() {
        finishAttempts += 1;
        throw new Error("reservation finish unavailable");
      }
    };
    const events = new InMemorySearchEventRepository();
    const service = new SearchService({
      adapter: {
        async search() {
          clock.advanceMs(250);
          return new FixtureSearchAdapter().search({
            keyword: "AI 穿搭",
            page: 1,
            pageSize: 10
          });
        }
      },
      events,
      rateLimits,
      keywordPepper: "search-pepper",
      clock
    });

    await expect(service.search(userId, { keyword: "AI 穿搭", page: 1 })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE"
    });

    expect(finishAttempts).toBe(1);
    expect(events.list()).toEqual([]);
  });
});

describe("InMemorySearchRateLimitRepository.tryStart", () => {
  it("allows only one simultaneous reservation inside the two second window", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const repository = new InMemorySearchRateLimitRepository({ clock });
    const userId = hashedUserId("openid-user-a");

    const [first, second] = await Promise.all([
      repository.tryStart({ userId }),
      repository.tryStart({ userId })
    ]);

    const successfulReservations = [first, second].filter((reservation) => reservation !== null);

    expect(successfulReservations).toHaveLength(1);

    await repository.finish({
      reservationId: successfulReservations[0]!.id,
      outcome: "succeeded",
      resultCount: 10,
      durationMs: 0,
      dataMode: "fixture"
    });

    clock.advanceMs(2_000);

    await expect(repository.tryStart({ userId })).resolves.not.toBeNull();
  });

  it("caps each user at thirty reservations per rolling hour", async () => {
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const repository = new InMemorySearchRateLimitRepository({ clock });
    const userId = hashedUserId("openid-user-a");

    for (let index = 0; index < 30; index += 1) {
      const reservation = await repository.tryStart({ userId });

      expect(reservation).not.toBeNull();

      await repository.finish({
        reservationId: reservation!.id,
        outcome: "succeeded",
        resultCount: 10,
        durationMs: 0,
        dataMode: "fixture"
      });

      clock.advanceMs(2_000);
    }

    await expect(repository.tryStart({ userId })).resolves.toBeNull();

    clock.advanceMs(3_600_000);

    await expect(repository.tryStart({ userId })).resolves.not.toBeNull();
  });
});
