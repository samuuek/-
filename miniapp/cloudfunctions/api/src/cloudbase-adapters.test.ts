import { describe, expect, it } from "vitest";

import { createCloudBaseRepositories } from "./cloudbase-adapters.js";
import { hashWechatUser } from "./identity.js";

type Document = Record<string, unknown>;

class FakeDatabase {
  readonly data = new Map<string, Map<string, Document>>();

  collection(name: string) {
    return new FakeCollection(this, name);
  }

  async runTransaction<T>(callback: (transaction: FakeDatabase) => Promise<T>) {
    return callback(this);
  }
}

class FakeCollection {
  constructor(private readonly database: FakeDatabase, private readonly name: string) {}

  doc(id: string) {
    return new FakeDocument(this.database, this.name, id);
  }

  where(query: Document) {
    return {
      get: async () => ({
        data: [...(this.database.data.get(this.name)?.values() ?? [])].filter((document) =>
          Object.entries(query).every(([key, value]) => document[key] === value)
        )
      }),
      remove: async () => {
        const collection = this.database.data.get(this.name) ?? new Map<string, Document>();
        for (const [id, document] of collection) {
          if (Object.entries(query).every(([key, value]) => document[key] === value)) collection.delete(id);
        }
        this.database.data.set(this.name, collection);
      }
    };
  }

  async add({ data }: { data: Document }) {
    const id = `generated-${this.database.data.get(this.name)?.size ?? 0}`;
    await this.doc(id).set({ data });
    return { _id: id };
  }
}

class FakeDocument {
  constructor(private readonly database: FakeDatabase, private readonly collectionName: string, private readonly id: string) {}

  async get() {
    const document = this.database.data.get(this.collectionName)?.get(this.id);
    if (!document) throw new Error("document does not exist");
    return { data: [{ ...document, _id: this.id }] };
  }

  async set({ data }: { data: Document }) {
    const collection = this.database.data.get(this.collectionName) ?? new Map<string, Document>();
    collection.set(this.id, { ...data });
    this.database.data.set(this.collectionName, collection);
  }

  async remove() {
    this.database.data.get(this.collectionName)?.delete(this.id);
  }
}

class FakeClock {
  constructor(private readonly nowMs: number) {}
  now() {
    return new Date(this.nowMs);
  }
}

describe("CloudBase repositories", () => {
  it("treats an access request document as pending only and rejects polluted request data", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(0) });

    await expect(repositories.accessRequests.createPending({ userId, requestCode: "REQUEST00001", state: "pending" })).resolves.toMatchObject({
      userId,
      state: "pending"
    });
    await database.collection("access_requests").doc(userId).set({
      data: { userId, requestCode: "REQUEST00001", state: "approved" }
    });

    await expect(repositories.accessRequests.findByUserId(userId)).rejects.toThrow(/access request/i);
  });

  it("returns the first favorite from deterministic atomic insert-or-get", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(0) });
    const base = {
      userId,
      platform: "douyin" as const,
      contentId: "video-a",
      title: "Fixture",
      authorName: "Author",
      coverUrl: "https://example.com/cover.jpg",
      officialUrl: "https://example.com/video-a",
      publishedAt: "2026-08-20T00:00:00.000Z",
      metrics: {},
      dataMode: "fixture" as const,
      savedAt: "2026-08-20T00:00:00.000Z"
    };

    const first = await repositories.favorites.insertOrGet({ ...base, id: "first" });
    const second = await repositories.favorites.insertOrGet({ ...base, id: "second", savedAt: "2026-08-20T00:01:00.000Z" });

    expect(second).toEqual(first);
    expect(await repositories.favorites.listByUserId(userId)).toEqual([first]);
  });

  it("atomically enforces search reservation spacing and preserves the first finished outcome", async () => {
    const database = new FakeDatabase();
    const userId = hashWechatUser("openid-a", "pepper");
    const repositories = createCloudBaseRepositories({ database, clock: new FakeClock(Date.parse("2026-08-20T00:00:00.000Z")) });

    const first = await repositories.rateLimits.tryStart({ userId });
    expect(first).not.toBeNull();
    await expect(repositories.rateLimits.tryStart({ userId })).resolves.toBeNull();
    const finished = await repositories.rateLimits.finish({
      reservationId: first!.id,
      outcome: "succeeded",
      resultCount: 10,
      durationMs: 25,
      dataMode: "fixture"
    });

    await expect(
      repositories.rateLimits.finish({
        reservationId: first!.id,
        outcome: "failed",
        resultCount: 0,
        durationMs: 26,
        dataMode: "fixture"
      })
    ).rejects.toThrow(/already finished/i);
    await expect(
      repositories.rateLimits.finish({
        reservationId: first!.id,
        outcome: "succeeded",
        resultCount: 10,
        durationMs: 25,
        dataMode: "fixture"
      })
    ).resolves.toEqual(finished);
  });
});
