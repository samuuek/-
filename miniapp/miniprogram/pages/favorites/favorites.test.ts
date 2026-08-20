import { describe, expect, it } from "vitest";

import type { CloudRequest } from "../../../shared/contracts.js";
import type { Favorite } from "../../../shared/domain.js";

import { createFavoritesPageModel, favoritesPageDefinition } from "./favorites.js";

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function favorite(id: string, contentId = "fixture-01"): Favorite {
  return {
    id,
    platform: "douyin",
    contentId,
    title: `标题 ${contentId}`,
    authorName: "测试作者",
    coverUrl: "https://example.com/cover.png",
    officialUrl: "https://www.douyin.com/video/123",
    publishedAt: "2026-08-20T00:00:00.000Z",
    metrics: { likeCount: 1 },
    dataMode: "fixture",
    savedAt: "2026-08-20T01:00:00.000Z"
  };
}

function favoritesResponse(items: Favorite[], page: number, hasMore: boolean) {
  return {
    result: {
      ok: true as const,
      operation: "favorites/list" as const,
      data: { items, page, hasMore }
    }
  };
}

function removeResponse() {
  return {
    result: {
      ok: true as const,
      operation: "favorites/remove" as const,
      data: { removed: true as const }
    }
  };
}

function cloud(implementation: (request: CloudRequest) => Promise<{ result: unknown }>) {
  return {
    callFunction: async (options: { name: "api"; data: CloudRequest }) => implementation(options.data)
  };
}

describe("createFavoritesPageModel", () => {
  it("loads the first favorites page", async () => {
    const model = createFavoritesPageModel({
      cloud: cloud(async () => favoritesResponse([favorite("favorite-1")], 1, false)),
      setData: () => undefined
    });

    await model.load();

    expect(model.getSnapshot().items[0]?.contentId).toBe("fixture-01");
  });

  it("deduplicates appended favorites by their public server handle", async () => {
    const pages = [
      favoritesResponse([favorite("favorite-1", "fixture-01")], 1, true),
      favoritesResponse([favorite("favorite-1", "fixture-01"), favorite("favorite-2", "fixture-02")], 2, false)
    ];
    const model = createFavoritesPageModel({
      cloud: cloud(async () => pages.shift()!),
      setData: () => undefined
    });

    await model.load();
    await model.loadNextPage();

    expect(model.getSnapshot().items.map((item) => item.id)).toEqual(["favorite-1", "favorite-2"]);
  });

  it("keeps loaded favorites visible when refresh has a transient error", async () => {
    let loads = 0;
    const model = createFavoritesPageModel({
      cloud: cloud(async () => {
        loads += 1;
        if (loads === 1) {
          return favoritesResponse([favorite("favorite-1")], 1, false);
        }
        throw new Error("network");
      }),
      setData: () => undefined
    });

    await model.load();
    await expect(model.load()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    expect(model.getSnapshot()).toMatchObject({
      items: [expect.objectContaining({ id: "favorite-1" })],
      errorCode: "SERVICE_UNAVAILABLE"
    });
  });

  it("removes a favorite optimistically and calls the owner-scoped remove operation", async () => {
    const requests: CloudRequest[] = [];
    const model = createFavoritesPageModel({
      cloud: cloud(async (request) => {
        requests.push(request);
        return request.operation === "favorites/list"
          ? favoritesResponse([favorite("favorite-1")], 1, false)
          : removeResponse();
      }),
      setData: () => undefined
    });

    await model.load();
    await model.remove("favorite-1");

    expect(model.getSnapshot().items).toHaveLength(0);
    expect(requests.at(-1)).toEqual({
      operation: "favorites/remove",
      payload: { platform: "douyin", contentId: "fixture-01" }
    });
  });

  it("rolls back a failed removal at its original position", async () => {
    const model = createFavoritesPageModel({
      cloud: cloud(async (request) => request.operation === "favorites/list"
        ? favoritesResponse([favorite("favorite-1"), favorite("favorite-2", "fixture-02")], 1, false)
        : Promise.reject(new Error("remove failed"))),
      setData: () => undefined
    });

    await model.load();
    const removal = model.remove("favorite-1");
    expect(model.getSnapshot().items.map((item) => item.id)).toEqual(["favorite-2"]);
    await expect(removal).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    expect(model.getSnapshot().items.map((item) => item.id)).toEqual(["favorite-1", "favorite-2"]);
  });

  it("coalesces duplicate removal requests while one remove is pending", async () => {
    const pending = deferred<{ result: unknown }>();
    let removeCalls = 0;
    const model = createFavoritesPageModel({
      cloud: cloud(async (request) => {
        if (request.operation === "favorites/list") {
          return favoritesResponse([favorite("favorite-1")], 1, false);
        }
        removeCalls += 1;
        return pending.promise;
      }),
      setData: () => undefined
    });

    await model.load();
    const first = model.remove("favorite-1");
    const second = model.remove("favorite-1");
    expect(removeCalls).toBe(1);
    pending.resolve(removeResponse());
    await Promise.all([first, second]);
  });

  it("does not roll back a stale or unloaded removal", async () => {
    const pending = deferred<{ result: unknown }>();
    const updates: unknown[] = [];
    let lists = 0;
    const model = createFavoritesPageModel({
      cloud: cloud(async (request) => {
        if (request.operation === "favorites/list") {
          lists += 1;
          return favoritesResponse([favorite("favorite-1", lists === 1 ? "fixture-01" : "fixture-new")], 1, false);
        }
        return pending.promise;
      }),
      setData: (update) => updates.push(update)
    });

    await model.load();
    const removal = model.remove("favorite-1");
    await model.load();
    const updatesBeforeUnload = updates.length;
    model.dispose();
    pending.reject(new Error("late failure"));
    await expect(removal).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    expect(model.getSnapshot().items.map((item) => item.contentId)).toEqual(["fixture-new"]);
    expect(updates).toHaveLength(updatesBeforeUnload);
  });

  it.each([
    ["A then B", ["fixture-01", "fixture-02"]],
    ["B then A", ["fixture-02", "fixture-01"]]
  ])("restores concurrent failed removals in stable original order when %s fails", async (_name, failures) => {
    const pending = new Map([
      ["fixture-01", deferred<{ result: unknown }>()],
      ["fixture-02", deferred<{ result: unknown }>()]
    ]);
    const model = createFavoritesPageModel({
      cloud: cloud(async (request) => {
        if (request.operation === "favorites/list") {
          return favoritesResponse([
            favorite("favorite-a", "fixture-01"),
            favorite("favorite-b", "fixture-02"),
            favorite("favorite-c", "fixture-03")
          ], 1, false);
        }
        if (request.operation !== "favorites/remove") {
          throw new Error("unexpected operation");
        }
        return pending.get(request.payload.contentId)!.promise;
      }),
      setData: () => undefined
    });

    await model.load();
    const removeA = model.remove("favorite-a");
    const removeB = model.remove("favorite-b");
    expect(model.getSnapshot().items.map((item) => item.id)).toEqual(["favorite-c"]);

    for (const contentId of failures) {
      pending.get(contentId)!.reject(new Error(`failed ${contentId}`));
      await (contentId === "fixture-01" ? expect(removeA).rejects : expect(removeB).rejects)
        .toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    }

    expect(model.getSnapshot().items.map((item) => item.id)).toEqual([
      "favorite-a",
      "favorite-b",
      "favorite-c"
    ]);
  });

  it("does not revive a successful removal when another old removal fails", async () => {
    const pendingA = deferred<{ result: unknown }>();
    const pendingB = deferred<{ result: unknown }>();
    const model = createFavoritesPageModel({
      cloud: cloud(async (request) => {
        if (request.operation === "favorites/list") {
          return favoritesResponse([
            favorite("favorite-a", "fixture-01"),
            favorite("favorite-b", "fixture-02"),
            favorite("favorite-c", "fixture-03")
          ], 1, false);
        }
        if (request.operation !== "favorites/remove") {
          throw new Error("unexpected operation");
        }
        return request.payload.contentId === "fixture-01" ? pendingA.promise : pendingB.promise;
      }),
      setData: () => undefined
    });

    await model.load();
    const removeA = model.remove("favorite-a");
    const removeB = model.remove("favorite-b");
    pendingA.resolve(removeResponse());
    await removeA;
    pendingB.reject(new Error("B failed after A succeeded"));
    await expect(removeB).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    expect(model.getSnapshot().items.map((item) => item.id)).toEqual(["favorite-b", "favorite-c"]);
  });

  it("turns an allowlist rejection into a rejected load promise and a fixed safe view state", async () => {
    const model = createFavoritesPageModel({
      cloud: cloud(async () => favoritesResponse([], 1, false)),
      setData: () => undefined,
      isAllowed: () => false
    });

    await expect(model.load()).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect(model.getSnapshot()).toMatchObject({ isLoading: false, errorCode: "ACCESS_DENIED" });
  });

  it("does not throw from onShow when access has been removed", () => {
    const model = createFavoritesPageModel({
      cloud: cloud(async () => favoritesResponse([], 1, false)),
      setData: () => undefined,
      isAllowed: () => false
    });

    expect(() => favoritesPageDefinition.onShow.call({ __model: model })).not.toThrow();
  });
});
