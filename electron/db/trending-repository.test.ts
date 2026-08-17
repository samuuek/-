import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase } from "./database";
import { TrendingRepository } from "./trending-repository";
import type { TrendingSnapshot } from "../../src/services/trending-service";

const request = {
  scope: "all" as const,
  window: "7d" as const,
  startAt: null,
  endAt: null,
  limit: 5 as const,
};

function snapshot(capturedAt: string, heatScore: number): Omit<TrendingSnapshot, "id"> {
  return {
    request,
    status: "completed",
    pausedPlatform: null,
    connectorVersions: { douyin: "douyin-visible-v1", xiaohongshu: "xhs-visible-v2" },
    capturedAt,
    videos: [{
      platform: "douyin",
      platformVideoId: "video-1",
      canonicalUrl: "https://www.douyin.com/video/video-1",
      authorPlatformId: "author-1",
      authorName: "作者",
      authorUrl: "https://www.douyin.com/user/author-1",
      title: "标题",
      body: null,
      contentType: "视频",
      hashtags: ["热门"],
      publishedAt: "2026-08-16T00:00:00.000Z",
      followers: 100,
      likes: 200,
      comments: 10,
      collections: null,
      shares: null,
      capturedAt: "2026-08-16T01:00:00.000Z",
      videoKey: "douyin:video-1",
      rank: 1,
      likeFollowerRatio: 2,
      freshness: 1,
      normalizedMetrics: { likes: 1, comments: 1, likeFollowerRatio: 1, freshness: 1 },
      heatScore,
      completeness: { available: 4, expected: 4, ratio: 1 },
    }],
    topics: [{
      rank: 1,
      name: "热门",
      platforms: ["douyin"],
      relatedVideoCount: 1,
      totalVisibleInteractions: 210,
      trend: null,
      heatScore: heatScore + 0.01,
      completeness: { available: 4, expected: 4, ratio: 1 },
    }],
  };
}

describe("TrendingRepository", () => {
  const resources: Array<{ database: ReturnType<typeof openDatabase>; directory: string }> = [];

  afterEach(() => {
    for (const { database, directory } of resources.splice(0)) {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function repository() {
    const directory = mkdtempSync(join(tmpdir(), "radar-trending-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    resources.push({ database, directory });
    return { database, repository: new TrendingRepository(database) };
  }

  it("round-trips the exact raw metrics, score, rank, completeness, versions, and capture time", () => {
    const { repository: store } = repository();
    const saved = store.saveSnapshot(snapshot("2026-08-16T02:00:00.000Z", 0.8125));

    expect(store.getLatest(request)).toEqual(saved);
    expect(saved.videos[0]).toMatchObject({
      likes: 200,
      comments: 10,
      collections: null,
      heatScore: 0.8125,
      rank: 1,
      completeness: { available: 4, expected: 4, ratio: 1 },
    });
    expect(saved.connectorVersions).toEqual({ douyin: "douyin-visible-v1", xiaohongshu: "xhs-visible-v2" });
    expect(saved.capturedAt).toBe("2026-08-16T02:00:00.000Z");
  });

  it("returns the newest snapshot only for the same normalized request", () => {
    const { repository: store } = repository();
    store.saveSnapshot(snapshot("2026-08-16T01:00:00.000Z", 0.25));
    const newest = store.saveSnapshot(snapshot("2026-08-16T02:00:00.000Z", 0.75));
    store.saveSnapshot({ ...snapshot("2026-08-16T03:00:00.000Z", 1), request: { ...request, limit: 10 } });

    expect(store.getLatest(request)).toEqual(newest);
    expect(store.getLatest({ ...request, scope: "douyin" })).toBeNull();
  });

  it("rejects malformed persisted JSON instead of weakening the database boundary", () => {
    const { database, repository: store } = repository();
    store.saveSnapshot(snapshot("2026-08-16T02:00:00.000Z", 0.5));
    database.prepare("UPDATE trending_discovery_snapshots SET snapshot_json = ?").run('{"unexpected":true}');

    expect(() => store.getLatest(request)).toThrow();
  });
});
