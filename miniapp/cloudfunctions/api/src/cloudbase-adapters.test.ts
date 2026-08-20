import { describe, expect, it } from "vitest";

import { createCloudBaseRepositories } from "./cloudbase-adapters.js";
import { hashWechatUser } from "./identity.js";
import { SafeLogger } from "./safe-logger.js";

type Document = Record<string, unknown>;
type Store = Map<string, Map<string, Document>>;

class FakeDatabase {
  data: Store = new Map();
  queryCalls: Array<{ collection: string; steps: unknown[] }> = [];
  private queued = Promise.resolve();

  collection(name: string) { return new FakeCollection(() => this.data, (next) => { this.data = next; }, name, this.queryCalls); }

  async runTransaction<T>(callback: (transaction: FakeTransaction) => Promise<T>) {
    const previous = this.queued;
    let release!: () => void;
    this.queued = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    const snapshot = cloneStore(this.data);
    try {
      const result = await callback(new FakeTransaction(snapshot, this.queryCalls));
      this.data = snapshot;
      return result;
    } finally {
      release();
    }
  }
}

class FakeTransaction {
  constructor(private readonly data: Store, private readonly queryCalls: Array<{ collection: string; steps: unknown[] }>) {}
  collection(name: string) { return new FakeCollection(() => this.data, (next) => replaceStore(this.data, next), name, this.queryCalls); }
}

class FakeCollection {
  constructor(private readonly readStore: () => Store, private readonly writeStore: (store: Store) => void, private readonly name: string, private readonly queryCalls: Array<{ collection: string; steps: unknown[] }>) {}
  doc(id: string) { return new FakeDocument(this.readStore, this.writeStore, this.name, id); }
  where(query: Document) {
    return new FakeQuery(this.readStore, this.writeStore, this.name, query, this.queryCalls);
  }
  async add({ data }: { data: Document }) {
    const id = `generated-${this.readStore().get(this.name)?.size ?? 0}`;
    await this.doc(id).set({ data });
    return { _id: id };
  }
}

class FakeQuery {
  private readonly steps: unknown[] = [];
  private readonly orders: Array<{ field: string; direction: "asc" | "desc" }> = [];
  private skipCount = 0;
  private limitCount: number | null = null;

  constructor(
    private readonly readStore: () => Store,
    private readonly writeStore: (store: Store) => void,
    private readonly name: string,
    private readonly query: Document,
    private readonly queryCalls: Array<{ collection: string; steps: unknown[] }>
  ) {
    this.steps.push(["where", structuredClone(query)]);
  }

  orderBy(field: string, direction: "asc" | "desc") {
    this.steps.push(["orderBy", field, direction]);
    this.orders.push({ field, direction });
    return this;
  }

  skip(count: number) {
    this.steps.push(["skip", count]);
    this.skipCount = count;
    return this;
  }

  limit(count: number) {
    this.steps.push(["limit", count]);
    this.limitCount = count;
    return this;
  }

  async get() {
    this.queryCalls.push({ collection: this.name, steps: structuredClone(this.steps) });
    const documents = [...(this.readStore().get(this.name) ?? new Map<string, Document>())]
      .map(([id, document]): Document => ({ ...document, _id: id }))
      .filter((document) => Object.entries(this.query).every(([key, value]) => document[key] === value))
      .sort((left, right) => {
        for (const { field, direction } of this.orders) {
          const comparison = String(left[field]).localeCompare(String(right[field]));
          if (comparison !== 0) return direction === "asc" ? comparison : -comparison;
        }
        return 0;
      });
    return {
      data: documents.slice(
        this.skipCount,
        this.limitCount === null ? undefined : this.skipCount + this.limitCount
      )
    };
  }

  async remove() {
    const next = cloneStore(this.readStore());
    for (const [id, document] of next.get(this.name) ?? []) {
      if (Object.entries(this.query).every(([key, value]) => document[key] === value)) {
        next.get(this.name)!.delete(id);
      }
    }
    this.writeStore(next);
  }
}

class FakeDocument {
  constructor(private readonly readStore: () => Store, private readonly writeStore: (store: Store) => void, private readonly collectionName: string, private readonly id: string) {}
  async get() {
    const document = this.readStore().get(this.collectionName)?.get(this.id);
    if (!document) throw new Error("document does not exist");
    return { data: [{ ...document, _id: this.id }] };
  }
  async set({ data }: { data: Document }) {
    const next = cloneStore(this.readStore());
    const collection = next.get(this.collectionName) ?? new Map<string, Document>();
    collection.set(this.id, structuredClone(data));
    next.set(this.collectionName, collection);
    this.writeStore(next);
  }
  async remove() {
    const next = cloneStore(this.readStore());
    next.get(this.collectionName)?.delete(this.id);
    this.writeStore(next);
  }
}

class FakeClock {
  constructor(private nowMs: number) {}
  now() { return new Date(this.nowMs); }
  advanceMs(durationMs: number) { this.nowMs += durationMs; }
}

function cloneStore(store: Store): Store {
  return new Map([...store].map(([collection, documents]) => [collection, new Map([...documents].map(([id, value]) => [id, structuredClone(value)]))]));
}
function replaceStore(target: Store, source: Store) { target.clear(); for (const [name, documents] of source) target.set(name, documents); }
function favorite(userId: ReturnType<typeof hashWechatUser>) {
  return { userId, id: "first", platform: "douyin" as const, contentId: "video-a", title: "Fixture", authorName: "Author", coverUrl: "https://example.com/cover.jpg", officialUrl: "https://example.com/video-a", publishedAt: "2026-08-20T00:00:00.000Z", metrics: {}, dataMode: "fixture" as const, savedAt: "2026-08-20T00:00:00.000Z" };
}

describe("CloudBase repositories", () => {
  it("queries owner-scoped favorite pages after the first 100 records with stable database ordering", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-paged", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(0) });

    for (let index = 100; index >= 0; index -= 1) {
      await repositories.favorites.insertOrGet({
        ...favorite(userId),
        id: `favorite-${String(index).padStart(3, "0")}`,
        contentId: `video-${String(index).padStart(3, "0")}`,
        savedAt: "2026-08-20T00:00:00.000Z"
      });
    }

    const page = await (repositories.favorites as never as {
      listPageByUserId(input: { userId: typeof userId; skip: number; limit: 11 }): Promise<Array<{ id: string }>>;
    }).listPageByUserId({ userId, skip: 100, limit: 11 });

    expect(page.map((item) => item.id)).toEqual(["favorite-100"]);
    expect(database.queryCalls.at(-1)).toEqual({
      collection: "favorites",
      steps: [
        ["where", { userId }],
        ["orderBy", "savedAt", "desc"],
        ["orderBy", "id", "asc"],
        ["skip", 100],
        ["limit", 11]
      ]
    });
  });

  it("treats access requests as pending-only and reads the exact fixture runtime configuration", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(0) });
    await repositories.accessRequests.createPending({ userId, requestCode: "REQUEST00001", state: "pending" });
    await database.collection("access_requests").doc(userId).set({ data: { userId, requestCode: "REQUEST00001", state: "approved" } });
    await expect(repositories.accessRequests.findByUserId(userId)).rejects.toThrow(/access request/i);
    await database.collection("service_config").doc("runtime").set({ data: { dataMode: "fixture", apiVersion: "v1", searchEnabled: true } });
    await expect(repositories.serviceConfig.getRuntime()).resolves.toEqual({ dataMode: "fixture", apiVersion: "v1", searchEnabled: true });
    await database.collection("service_config").doc("runtime").set({ data: { dataMode: "official", apiVersion: "v1", searchEnabled: true } });
    await expect(repositories.serviceConfig.getRuntime()).rejects.toThrow(/configuration/i);
  });

  it("uses deterministic favorite IDs, rejects imported pollution, and returns one concurrent first record", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(0) });
    const first = favorite(userId);
    const [left, right] = await Promise.all([repositories.favorites.insertOrGet(first), repositories.favorites.insertOrGet({ ...first, id: "second", savedAt: "2026-08-20T00:01:00.000Z" })]);
    expect(left).toEqual(right);
    const stored = (await repositories.favorites.listPageByUserId({ userId, skip: 0, limit: 11 }))[0]!;
    await database.collection("favorites").doc("imported-wrong-id").set({ data: { ...stored } });
    await expect(repositories.favorites.listPageByUserId({ userId, skip: 0, limit: 11 })).rejects.toThrow(/favorite document identity/i);
  });

  it("writes audit and durable security log TTL fields as BSON dates", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(0) });
    await repositories.searchEvents.save({ userId, keywordDigest: "a".repeat(64), page: 1, status: "succeeded", resultCount: 1, durationMs: 2, dataMode: "fixture", createdAt: "2026-08-20T00:00:00.000Z" });
    const logger = new SafeLogger({ async write(record) { await repositories.securityLogs.save(record); } }, () => new Date("2026-08-20T00:00:00.000Z"));
    await logger.log({ event: "request_completed", count: 1, durationMs: 2 });
    expect(database.data.get("search_events")?.values().next().value?.createdAt).toBeInstanceOf(Date);
    expect(database.data.get("security_logs")?.values().next().value?.createdAt).toBeInstanceOf(Date);
  });

  it("serializes concurrent rate reservations and rolls failed transactions back", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(Date.parse("2026-08-20T00:00:00.000Z")) });
    const [left, right] = await Promise.all([repositories.rateLimits.tryStart({ userId }), repositories.rateLimits.tryStart({ userId })]);
    expect([left, right].filter(Boolean)).toHaveLength(1);
    await expect(database.runTransaction(async (transaction) => { await transaction.collection("rollback").doc("only-in-transaction").set({ data: { value: true } }); throw new Error("abort"); })).rejects.toThrow("abort");
    await expect(database.collection("rollback").doc("only-in-transaction").get()).rejects.toThrow(/does not exist/i);
  });

  it("stores a BSON updatedAt on rate starts and finishes without privacy clearing the rate state", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-rate-state", "pepper");
    const clock = new FakeClock(Date.parse("2026-08-20T00:00:00.000Z"));
    const repositories = createCloudBaseRepositories({ database, clock });

    const reservation = await repositories.rateLimits.tryStart({ userId });
    expect(((await database.collection("search_rate_states").doc(userId).get()).data[0] as Document).updatedAt)
      .toEqual(new Date("2026-08-20T00:00:00.000Z"));

    clock.advanceMs(25);
    await repositories.rateLimits.finish({
      reservationId: reservation!.id,
      outcome: "failed",
      resultCount: 0,
      durationMs: 25,
      dataMode: "fixture"
    });
    const finishedState = structuredClone((await database.collection("search_rate_states").doc(userId).get()).data);
    expect((finishedState[0] as Document).updatedAt).toEqual(new Date("2026-08-20T00:00:00.025Z"));

    await repositories.searchEvents.clearByUserId(userId);
    expect((await database.collection("search_rate_states").doc(userId).get()).data).toEqual(finishedState);
  });

  it("expires thirty failed reservations individually in the rolling one-hour window", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-rolling-failures", "pepper");
    const initialMs = Date.parse("2026-08-20T00:00:00.000Z");
    const clock = new FakeClock(initialMs);
    const repositories = createCloudBaseRepositories({ database, clock });
    await database.collection("search_rate_states").doc(userId).set({
      data: { userId, reservations: [], updatedAt: new Date(initialMs) }
    });
    const ids: string[] = [];

    for (let index = 0; index < 30; index += 1) {
      const reservation = await repositories.rateLimits.tryStart({ userId });
      expect(reservation).not.toBeNull();
      ids.push(reservation!.id);
      await repositories.rateLimits.finish({
        reservationId: reservation!.id,
        outcome: "failed",
        resultCount: 0,
        durationMs: index,
        dataMode: "fixture"
      });
      clock.advanceMs(2_000);
    }

    await expect(repositories.rateLimits.tryStart({ userId })).resolves.toBeNull();
    clock.advanceMs(3_540_000);
    const replacement = await repositories.rateLimits.tryStart({ userId });
    expect(replacement).not.toBeNull();
    await repositories.rateLimits.finish({
      reservationId: replacement!.id,
      outcome: "failed",
      resultCount: 0,
      durationMs: 0,
      dataMode: "fixture"
    });

    const state = (await database.collection("search_rate_states").doc(userId).get()).data[0] as Document;
    const reservations = state.reservations as Array<{ id: string }>;
    expect(reservations).toHaveLength(30);
    expect(reservations.some((reservation) => reservation.id === ids[0])).toBe(false);
    expect(reservations.some((reservation) => reservation.id === ids[1])).toBe(true);
    expect(reservations.at(-1)?.id).toBe(replacement!.id);
    expect(state.updatedAt).toEqual(new Date("2026-08-20T01:00:00.000Z"));
  });

  it("keeps the first finished reservation immutable across idempotent and conflicting finishes", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(Date.parse("2026-08-20T00:00:00.000Z")) });
    const reservation = await repositories.rateLimits.tryStart({ userId });
    const first = await repositories.rateLimits.finish({ reservationId: reservation!.id, outcome: "succeeded", resultCount: 10, durationMs: 25, dataMode: "fixture" });
    const storedAfterFirst = structuredClone((await database.collection("search_rate_states").doc(userId).get()).data);

    await expect(repositories.rateLimits.finish({ reservationId: reservation!.id, outcome: "succeeded", resultCount: 10, durationMs: 25, dataMode: "fixture" })).resolves.toEqual(first);
    expect((await database.collection("search_rate_states").doc(userId).get()).data).toEqual(storedAfterFirst);
    await expect(repositories.rateLimits.finish({ reservationId: reservation!.id, outcome: "failed", resultCount: 0, durationMs: 25, dataMode: "fixture" })).rejects.toThrow(/already finished/i);
    await expect(repositories.rateLimits.finish({ reservationId: reservation!.id, outcome: "succeeded", resultCount: 9, durationMs: 25, dataMode: "fixture" })).rejects.toThrow(/already finished/i);
    expect((await database.collection("search_rate_states").doc(userId).get()).data).toEqual(storedAfterFirst);

    const concurrent = await Promise.allSettled([
      repositories.rateLimits.finish({ reservationId: reservation!.id, outcome: "succeeded", resultCount: 10, durationMs: 25, dataMode: "fixture" }),
      repositories.rateLimits.finish({ reservationId: reservation!.id, outcome: "failed", resultCount: 0, durationMs: 25, dataMode: "fixture" })
    ]);
    expect(concurrent.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((await database.collection("search_rate_states").doc(userId).get()).data).toEqual(storedAfterFirst);
  });
});
