import { describe, expect, it } from "vitest";

import { createCloudBaseRepositories } from "./cloudbase-adapters.js";
import { hashWechatUser } from "./identity.js";
import { SafeLogger } from "./safe-logger.js";

type Document = Record<string, unknown>;
type Store = Map<string, Map<string, Document>>;

class FakeDatabase {
  data: Store = new Map();
  private queued = Promise.resolve();

  collection(name: string) { return new FakeCollection(() => this.data, (next) => { this.data = next; }, name); }

  async runTransaction<T>(callback: (transaction: FakeTransaction) => Promise<T>) {
    const previous = this.queued;
    let release!: () => void;
    this.queued = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    const snapshot = cloneStore(this.data);
    try {
      const result = await callback(new FakeTransaction(snapshot));
      this.data = snapshot;
      return result;
    } finally {
      release();
    }
  }
}

class FakeTransaction {
  constructor(private readonly data: Store) {}
  collection(name: string) { return new FakeCollection(() => this.data, (next) => replaceStore(this.data, next), name); }
}

class FakeCollection {
  constructor(private readonly readStore: () => Store, private readonly writeStore: (store: Store) => void, private readonly name: string) {}
  doc(id: string) { return new FakeDocument(this.readStore, this.writeStore, this.name, id); }
  where(query: Document) {
    return {
      get: async () => ({ data: [...(this.readStore().get(this.name) ?? new Map<string, Document>())].map(([id, document]): Document => ({ ...document, _id: id })).filter((document) => Object.entries(query).every(([key, value]) => document[key] === value)) }),
      remove: async () => {
        const next = cloneStore(this.readStore());
        for (const [id, document] of next.get(this.name) ?? []) if (Object.entries(query).every(([key, value]) => document[key] === value)) next.get(this.name)!.delete(id);
        this.writeStore(next);
      }
    };
  }
  async add({ data }: { data: Document }) {
    const id = `generated-${this.readStore().get(this.name)?.size ?? 0}`;
    await this.doc(id).set({ data });
    return { _id: id };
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
}

function cloneStore(store: Store): Store {
  return new Map([...store].map(([collection, documents]) => [collection, new Map([...documents].map(([id, value]) => [id, structuredClone(value)]))]));
}
function replaceStore(target: Store, source: Store) { target.clear(); for (const [name, documents] of source) target.set(name, documents); }
function favorite(userId: ReturnType<typeof hashWechatUser>) {
  return { userId, id: "first", platform: "douyin" as const, contentId: "video-a", title: "Fixture", authorName: "Author", coverUrl: "https://example.com/cover.jpg", officialUrl: "https://example.com/video-a", publishedAt: "2026-08-20T00:00:00.000Z", metrics: {}, dataMode: "fixture" as const, savedAt: "2026-08-20T00:00:00.000Z" };
}

describe("CloudBase repositories", () => {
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
    const stored = (await repositories.favorites.listByUserId(userId))[0]!;
    await database.collection("favorites").doc("imported-wrong-id").set({ data: { ...stored } });
    await expect(repositories.favorites.listByUserId(userId)).rejects.toThrow(/favorite document identity/i);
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
