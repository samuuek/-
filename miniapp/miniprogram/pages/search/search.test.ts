import { describe, expect, it } from "vitest";

import type { CloudRequest } from "../../../shared/contracts.js";
import type { NormalizedVideo } from "../../../shared/domain.js";

import { isOfficialContentUrl } from "../../components/video-card/video-card.js";
import { createSearchPageModel, resolveOfficialNavigationUrl, searchPageDefinition } from "./search.js";

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function video(contentId: string): NormalizedVideo {
  return {
    platform: "douyin",
    contentId,
    title: `标题 ${contentId}`,
    authorName: "测试作者",
    coverUrl: "https://example.com/cover.png",
    officialUrl: "https://www.douyin.com/video/123",
    publishedAt: "2026-08-20T00:00:00.000Z",
    metrics: { likeCount: 1 },
    dataMode: "fixture"
  };
}

function successfulSearchResponse(items: NormalizedVideo[], page: number, hasMore: boolean) {
  return {
    result: {
      ok: true as const,
      operation: "search/videos" as const,
      data: { items, page, hasMore, dataMode: "fixture" as const }
    }
  };
}

function successfulFavoriteResponse(item: NormalizedVideo) {
  return {
    result: {
      ok: true as const,
      operation: "favorites/add" as const,
      data: { ...item, id: `favorite-${item.contentId}`, savedAt: "2026-08-20T00:00:00.000Z" }
    }
  };
}

function createCloud(implementation: (request: CloudRequest) => Promise<{ result: unknown }>) {
  return {
    callFunction: async (options: { name: "api"; data: CloudRequest }) => implementation(options.data)
  };
}

describe("createSearchPageModel", () => {
  it("only permits an official-mode HTTPS Douyin URL for explicit outbound navigation", () => {
    expect(isOfficialContentUrl({ ...video("official"), dataMode: "douyin-official" })).toBe(true);
    expect(isOfficialContentUrl({ ...video("official"), dataMode: "douyin-official", officialUrl: "https://example.com/video" })).toBe(false);
    expect(isOfficialContentUrl(video("fixture"))).toBe(false);
  });

  it("does not trust an arbitrary component event URL for official navigation", () => {
    const official = { ...video("official"), dataMode: "douyin-official" };
    expect(resolveOfficialNavigationUrl([official], "official", official.officialUrl)).toBe(official.officialUrl);
    expect(resolveOfficialNavigationUrl([official], "official", "https://example.com/forged")).toBeNull();
    expect(resolveOfficialNavigationUrl([video("fixture")], "fixture", "https://www.douyin.com/video/123")).toBeNull();
  });

  it("shows the fixture banner and disables official navigation for fixture results", async () => {
    const model = createSearchPageModel({
      cloud: createCloud(async () => successfulSearchResponse([video("fixture-01")], 1, false)),
      setData: () => undefined
    });

    await model.search("穿搭");

    expect(model.getSnapshot()).toMatchObject({
      dataMode: "fixture",
      banner: "测试数据，不代表抖音实时结果",
      items: [expect.objectContaining({ contentId: "fixture-01", canOpenOfficialUrl: false })]
    });
  });

  it("ignores an older search response when a newer keyword succeeds first", async () => {
    const slow = createDeferred<{ result: unknown }>();
    const fast = createDeferred<{ result: unknown }>();
    const calls = [slow, fast];
    const model = createSearchPageModel({
      cloud: createCloud(async () => calls.shift()!.promise),
      setData: () => undefined
    });

    const older = model.search("旧关键词");
    const newer = model.search("新关键词");
    fast.resolve(successfulSearchResponse([video("fixture-new")], 1, false));
    await newer;
    slow.resolve(successfulSearchResponse([video("fixture-old")], 1, false));
    await older;

    expect(model.getSnapshot().items.map((item) => item.contentId)).toEqual(["fixture-new"]);
    expect(model.getSnapshot().keyword).toBe("新关键词");
  });

  it("appends a later page without duplicate content IDs", async () => {
    const pages = [
      successfulSearchResponse([video("fixture-01"), video("fixture-02")], 1, true),
      successfulSearchResponse([video("fixture-02"), video("fixture-11"), video("fixture-11")], 2, false)
    ];
    const model = createSearchPageModel({
      cloud: createCloud(async () => pages.shift()!),
      setData: () => undefined
    });

    await model.search("穿搭");
    await model.loadNextPage();

    expect(model.getSnapshot().items.map((item) => item.contentId)).toEqual([
      "fixture-01",
      "fixture-02",
      "fixture-11"
    ]);
  });

  it("preserves the last successful results when the next page fails", async () => {
    const model = createSearchPageModel({
      cloud: createCloud(async (request) => {
        if (request.operation === "search/videos" && request.payload.page === 1) {
          return successfulSearchResponse([video("fixture-01")], 1, true);
        }
        throw new Error("network error");
      }),
      setData: () => undefined
    });

    await model.search("穿搭");
    await expect(model.loadNextPage()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    expect(model.getSnapshot()).toMatchObject({
      items: [expect.objectContaining({ contentId: "fixture-01" })],
      errorCode: "SERVICE_UNAVAILABLE"
    });
  });

  it("rolls back an optimistic favorite when the cloud write fails", async () => {
    const item = video("fixture-01");
    const model = createSearchPageModel({
      cloud: createCloud(async (request) => {
        if (request.operation === "search/videos") {
          return successfulSearchResponse([item], 1, false);
        }
        throw new Error("write failed");
      }),
      setData: () => undefined
    });

    await model.search("穿搭");
    const favorite = model.favorite(item.contentId);
    expect(model.getSnapshot().items[0]?.isFavorite).toBe(true);
    await expect(favorite).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(model.getSnapshot().items[0]?.isFavorite).toBe(false);
  });

  it("does not let an old failed favorite overwrite a newer search result", async () => {
    const favoriteWrite = createDeferred<{ result: unknown }>();
    const original = video("fixture-01");
    const refreshed = { ...video("fixture-01"), title: "更新后的搜索结果" };
    let searchCount = 0;
    const model = createSearchPageModel({
      cloud: createCloud(async (request) => {
        if (request.operation === "favorites/add") {
          return favoriteWrite.promise;
        }
        searchCount += 1;
        return successfulSearchResponse(searchCount === 1 ? [original] : [refreshed], 1, false);
      }),
      setData: () => undefined
    });

    await model.search("初始搜索");
    const favorite = model.favorite(original.contentId);
    await model.search("更新搜索");
    favoriteWrite.reject(new Error("late favorite failure"));
    await expect(favorite).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    expect(model.getSnapshot()).toMatchObject({
      keyword: "更新搜索",
      errorCode: null,
      items: [expect.objectContaining({ title: "更新后的搜索结果", isFavorite: false })]
    });
  });

  it("does not let an old successful favorite overwrite a newer search result", async () => {
    const favoriteWrite = createDeferred<{ result: unknown }>();
    const original = video("fixture-01");
    const refreshed = { ...video("fixture-01"), title: "更新后的搜索结果" };
    let searchCount = 0;
    const model = createSearchPageModel({
      cloud: createCloud(async (request) => {
        if (request.operation === "favorites/add") {
          return favoriteWrite.promise;
        }
        searchCount += 1;
        return successfulSearchResponse(searchCount === 1 ? [original] : [refreshed], 1, false);
      }),
      setData: () => undefined
    });

    await model.search("初始搜索");
    const favorite = model.favorite(original.contentId);
    await model.search("更新搜索");
    favoriteWrite.resolve(successfulFavoriteResponse(original));
    await favorite;

    expect(model.getSnapshot()).toMatchObject({
      keyword: "更新搜索",
      errorCode: null,
      items: [expect.objectContaining({ title: "更新后的搜索结果", isFavorite: false })]
    });
  });

  it("does not render pending search or favorite completions after page unload", async () => {
    const searchRequest = createDeferred<{ result: unknown }>();
    const favoriteWrite = createDeferred<{ result: unknown }>();
    const updates: unknown[] = [];
    let call = 0;
    const model = createSearchPageModel({
      cloud: createCloud(async (request) => {
        if (request.operation === "favorites/add") {
          return favoriteWrite.promise;
        }
        call += 1;
        return call === 1 ? searchRequest.promise : successfulSearchResponse([video("fixture-01")], 1, false);
      }),
      setData: (update) => updates.push(update)
    });

    const pendingSearch = model.search("等待的搜索");
    const updateCountBeforeUnload = updates.length;
    searchPageDefinition.onUnload.call({ __model: model });
    searchRequest.resolve(successfulSearchResponse([video("fixture-late")], 1, false));
    await pendingSearch;
    expect(updates).toHaveLength(updateCountBeforeUnload);

    const active = createSearchPageModel({
      cloud: createCloud(async (request) => {
        if (request.operation === "favorites/add") {
          return favoriteWrite.promise;
        }
        return successfulSearchResponse([video("fixture-01")], 1, false);
      }),
      setData: (update) => updates.push(update)
    });
    await active.search("可收藏结果");
    const pendingFavorite = active.favorite("fixture-01");
    const updateCountBeforeFavoriteUnload = updates.length;
    searchPageDefinition.onUnload.call({ __model: active });
    favoriteWrite.reject(new Error("late favorite failure"));
    await expect(pendingFavorite).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(updates).toHaveLength(updateCountBeforeFavoriteUnload);
  });

  it("blocks blank searches and duplicate in-flight submissions", async () => {
    const deferred = createDeferred<{ result: unknown }>();
    let callCount = 0;
    const model = createSearchPageModel({
      cloud: createCloud(async () => {
        callCount += 1;
        return deferred.promise;
      }),
      setData: () => undefined
    });

    await expect(model.search("   ")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    const first = model.search("穿搭");
    await expect(model.search("穿搭")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(callCount).toBe(1);
    deferred.resolve(successfulSearchResponse([video("fixture-01")], 1, false));
    await first;
  });
});
