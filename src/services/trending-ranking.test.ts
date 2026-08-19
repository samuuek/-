import { describe, expect, it } from "vitest";

import type { TrendingVideoCandidate } from "../domain/trending";
import type { VideoRecord } from "../domain/video";
import { aggregateTrendingTopics, rankTrendingVideos } from "./trending-ranking";

const NOW = new Date("2026-08-16T00:00:00.000Z");

function candidate(
  id: string,
  overrides: Partial<VideoRecord & { windowHours: number }> = {},
): TrendingVideoCandidate {
  return {
    platform: "douyin",
    platformVideoId: id,
    canonicalUrl: `https://www.douyin.com/video/${id}`,
    authorPlatformId: `author-${id}`,
    authorName: `作者 ${id}`,
    authorUrl: `https://www.douyin.com/user/${id}`,
    title: `视频 ${id}`,
    body: null,
    contentType: "口播",
    hashtags: [],
    publishedAt: "2026-08-15T12:00:00.000Z",
    followers: 100,
    likes: 100,
    comments: 10,
    collections: null,
    shares: null,
    capturedAt: NOW.toISOString(),
    windowHours: 24,
    ...overrides,
  };
}

describe("rankTrendingVideos", () => {
  it("normalizes each metric within the batch and applies the exact available weights", () => {
    const ranked = rankTrendingVideos([
      candidate("b", {
        platform: "xiaohongshu",
        canonicalUrl: "https://www.xiaohongshu.com/explore/b",
        likes: 10,
        comments: 2,
        followers: 5,
        publishedAt: "2026-08-15T12:00:00.000Z",
      }),
      candidate("c", {
        likes: 60,
        comments: 11,
        followers: 40,
        publishedAt: "2026-08-15T00:00:00.000Z",
      }),
      candidate("a", {
        likes: 110,
        comments: 20,
        followers: 110,
        publishedAt: NOW.toISOString(),
      }),
    ], NOW);

    expect(ranked.map((item) => item.videoKey)).toEqual([
      "douyin:a",
      "douyin:c",
      "xiaohongshu:b",
    ]);
    expect(ranked.map((item) => item.rank)).toEqual([1, 2, 3]);
    expect(ranked.map((item) => item.heatScore)).toEqual([
      expect.closeTo(0.8, 12),
      expect.closeTo(0.45, 12),
      expect.closeTo(0.25, 12),
    ]);
    expect(ranked[0].normalizedMetrics).toEqual({
      likes: 1,
      comments: 1,
      likeFollowerRatio: 0,
      freshness: 1,
    });
  });

  it("reduces completeness and weight instead of inventing a missing follower ratio", () => {
    const [ranked] = rankTrendingVideos([
      candidate("missing-followers", { followers: null, publishedAt: NOW.toISOString() }),
    ], NOW);

    expect(ranked.likeFollowerRatio).toBeNull();
    expect(ranked.normalizedMetrics.likeFollowerRatio).toBeNull();
    expect(ranked.completeness).toEqual({ available: 3, expected: 4, ratio: 0.75 });
    expect(ranked.heatScore).toBe(1);
  });

  it("treats zero followers as unavailable rather than an infinite or zero ratio", () => {
    const [ranked] = rankTrendingVideos([candidate("zero-followers", { followers: 0 })], NOW);

    expect(ranked.likeFollowerRatio).toBeNull();
    expect(ranked.completeness).toEqual({ available: 3, expected: 4, ratio: 0.75 });
  });

  it("computes freshness from each candidate time window and clamps out-of-window ages", () => {
    const ranked = rankTrendingVideos([
      candidate("fresh", { publishedAt: NOW.toISOString() }),
      candidate("half", { publishedAt: "2026-08-15T12:00:00.000Z" }),
      candidate("edge", { publishedAt: "2026-08-15T00:00:00.000Z" }),
      candidate("old", { publishedAt: "2026-08-14T00:00:00.000Z" }),
      candidate("missing-date", { publishedAt: null }),
    ], NOW);

    const byKey = new Map(ranked.map((video) => [video.videoKey, video]));
    expect(byKey.get("douyin:fresh")?.freshness).toBe(1);
    expect(byKey.get("douyin:half")?.freshness).toBe(0.5);
    expect(byKey.get("douyin:edge")?.freshness).toBe(0);
    expect(byKey.get("douyin:old")?.freshness).toBe(0);
    expect(byKey.get("douyin:missing-date")?.freshness).toBeNull();
    expect(byKey.get("douyin:missing-date")?.completeness).toEqual({
      available: 3,
      expected: 4,
      ratio: 0.75,
    });
  });

  it("breaks equal-score ties by newer publication time and then stable video key", () => {
    const ranked = rankTrendingVideos([
      candidate("z", { publishedAt: "2026-08-14T00:00:00.000Z" }),
      candidate("b", { publishedAt: "2026-08-15T00:00:00.000Z" }),
      candidate("a", { publishedAt: "2026-08-15T00:00:00.000Z" }),
    ], NOW);

    expect(ranked.map((item) => item.videoKey)).toEqual(["douyin:a", "douyin:b", "douyin:z"]);
  });
});

describe("aggregateTrendingTopics", () => {
  it("normalizes hashtags, aggregates visible interactions, and uses the top-three mean bonus", () => {
    const ranked = rankTrendingVideos([
      candidate("one", {
        hashtags: ["  #Topic  "],
        likes: 40,
        comments: 4,
        collections: 3,
        shares: 2,
      }),
      candidate("two", {
        platform: "xiaohongshu",
        canonicalUrl: "https://www.xiaohongshu.com/explore/two",
        hashtags: ["#topic", " #TOPIC "],
        likes: 30,
        comments: null,
        collections: null,
        shares: 1,
      }),
      candidate("three", { hashtags: ["Topic"], likes: 20, comments: 2 }),
      candidate("four", { hashtags: ["#TOPIC"], likes: 10, comments: 1 }),
    ], NOW);
    const topics = aggregateTrendingTopics(ranked);
    const topic = topics.find((item) => item.name === "topic");

    expect(topic).toBeDefined();
    expect(topic?.rank).toBe(1);
    expect(topic?.relatedVideoCount).toBe(4);
    expect(topic?.platforms).toEqual(["douyin", "xiaohongshu"]);
    expect(topic?.totalVisibleInteractions).toBe(113);
    const topThreeMean = ranked.slice(0, 3).reduce((sum, video) => sum + video.heatScore, 0) / 3;
    expect(topic?.heatScore).toBeCloseTo(topThreeMean + 0.05 * Math.log1p(4), 12);
    expect(topic?.completeness).toEqual({ available: 15, expected: 16, ratio: 0.9375 });
  });

  it("removes only one leading hash, ignores empty tags, and orders tied names stably", () => {
    const ranked = rankTrendingVideos([
      candidate("tags", { hashtags: [" #Zulu ", "#alpha", "##Double", " # ", "   "] }),
    ], NOW);

    expect(aggregateTrendingTopics(ranked).map((topic) => topic.name)).toEqual([
      "#double",
      "alpha",
      "zulu",
    ]);
  });

  it("keeps all-missing visible interactions absent instead of inventing a zero total", () => {
    const ranked = rankTrendingVideos([
      candidate("no-interactions", {
        hashtags: ["#empty"],
        likes: null,
        comments: null,
        collections: null,
        shares: null,
      }),
    ], NOW);

    expect(aggregateTrendingTopics(ranked)[0].totalVisibleInteractions).toBeNull();
  });

});
