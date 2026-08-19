import { describe, expect, it } from "vitest";

import { ConnectorPauseError } from "../../electron/browser/browser-policy";
import type { VideoResultPage } from "../../electron/db/video-repository";
import type { TrendingConnector } from "../connectors/trending-connector";
import type { Platform, VideoRecord } from "../domain/video";
import {
  parseTrendingRequest,
  TrendingService,
  type NewTrendingSnapshot,
  type TrendingSnapshot,
} from "./trending-service";

const NOW = new Date("2026-08-16T12:00:00.000Z");

function record(platform: Platform, id: string, likes: number, hashtags = [`topic-${id}`]): VideoRecord {
  const root = platform === "douyin" ? "https://www.douyin.com" : "https://www.xiaohongshu.com";
  return {
    platform,
    platformVideoId: id,
    canonicalUrl: `${root}/${platform === "douyin" ? "video" : "explore"}/${id}`,
    authorPlatformId: `author-${id}`,
    authorName: `作者 ${id}`,
    authorUrl: `${root}/user/${id}`,
    title: `视频 ${id}`,
    body: null,
    contentType: "视频",
    hashtags,
    publishedAt: "2026-08-16T06:00:00.000Z",
    followers: 100,
    likes,
    comments: Math.floor(likes / 10),
    collections: null,
    shares: null,
    capturedAt: NOW.toISOString(),
  };
}

class MemorySnapshots {
  saved: TrendingSnapshot[] = [];

  saveSnapshot(input: NewTrendingSnapshot): TrendingSnapshot {
    const saved = { ...input, id: `snapshot-${this.saved.length + 1}` };
    this.saved.push(saved);
    return saved;
  }
}

class RecordingTrendingConnector implements TrendingConnector {
  readonly version: string;

  constructor(
    readonly platform: Platform,
    private readonly records: readonly VideoRecord[],
    private readonly events: string[],
    private readonly pauseAfter?: number,
  ) {
    this.version = `${platform}-visible-v1`;
  }

  async *discover(_request: unknown, signal: AbortSignal): AsyncIterable<VideoRecord> {
    this.events.push(`${this.platform}:start`);
    let index = 0;
    for (const item of this.records) {
      if (signal.aborted) {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }
      yield item;
      index += 1;
      if (index === this.pauseAfter) {
        throw new ConnectorPauseError("verification-required", {
          platform: this.platform,
          diagnostic: `${this.platform}-verification-required`,
          pageUrl: null,
        });
      }
    }
    this.events.push(`${this.platform}:end`);
  }
}

function noLocalResults(): { listSearchJobResults(query: { jobId: string; limit: number; offset: number }): VideoResultPage } {
  return { listSearchJobResults: () => ({ items: [], total: 0 }) };
}

describe("parseTrendingRequest", () => {
  it("applies the approved all-platform, seven-day, Top-5 defaults", () => {
    expect(parseTrendingRequest({})).toEqual({
      scope: "all",
      window: "7d",
      startAt: null,
      endAt: null,
      limit: 5,
    });
  });

  it.each([5, 10, 20] as const)("accepts the approved Top-%i option", (limit) => {
    expect(parseTrendingRequest({ limit }).limit).toBe(limit);
  });

  it("requires a selected search job for current-topic and a valid explicit custom range", () => {
    expect(() => parseTrendingRequest({ scope: "current-topic" })).toThrow();
    expect(() => parseTrendingRequest({ window: "custom", startAt: "2026-08-02T00:00:00Z", endAt: null })).toThrow();
    expect(() => parseTrendingRequest({ limit: 6 })).toThrow();
    expect(() => parseTrendingRequest({ extra: true })).toThrow();
  });
});

describe("TrendingService", () => {
  it("merges all connectors serially, ranks the complete batch, then slices videos and topics to Top 5", async () => {
    const events: string[] = [];
    const candidates = Array.from({ length: 7 }, (_, index) => record("douyin", `d-${index}`, 10 + index, [`topic-${index}`]));
    const xhs = Array.from({ length: 2 }, (_, index) => record("xiaohongshu", `x-${index}`, 100 + index, [`topic-x-${index}`]));
    const snapshots = new MemorySnapshots();
    const service = new TrendingService([
      new RecordingTrendingConnector("douyin", candidates, events),
      new RecordingTrendingConnector("xiaohongshu", xhs, events),
    ], snapshots, noLocalResults(), () => NOW);

    const result = await service.discover({}, new AbortController().signal);

    expect(events).toEqual(["douyin:start", "douyin:end", "xiaohongshu:start", "xiaohongshu:end"]);
    expect(result.status).toBe("completed");
    expect(result.videos).toHaveLength(5);
    expect(result.topics).toHaveLength(5);
    expect(result.videos.map((video) => video.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(result.videos[0].platform).toBe("xiaohongshu");
    expect(snapshots.saved).toEqual([result]);
  });

  it("routes a single-platform request only to that connector and supports Top 10 and Top 20", async () => {
    for (const limit of [10, 20] as const) {
      const events: string[] = [];
      const items = Array.from({ length: 22 }, (_, index) => record("xiaohongshu", `x-${index}`, index));
      const service = new TrendingService([
        new RecordingTrendingConnector("douyin", [record("douyin", "never", 999)], events),
        new RecordingTrendingConnector("xiaohongshu", items, events),
      ], new MemorySnapshots(), noLocalResults(), () => NOW);

      const result = await service.discover({ scope: "xiaohongshu", limit }, new AbortController().signal);

      expect(events).toEqual(["xiaohongshu:start", "xiaohongshu:end"]);
      expect(result.videos).toHaveLength(limit);
    }
  });

  it("routes current-topic to the selected stored search job without calling live connectors", async () => {
    const events: string[] = [];
    const queries: Array<{ jobId: string; limit: number; offset: number }> = [];
    const localItems = [record("douyin", "local-a", 20), record("xiaohongshu", "local-b", 40)].map((item) => ({
      ...item,
      matchType: "direct-topic" as const,
      matchedTerms: ["职场"],
    }));
    const local = {
      listSearchJobResults(query: { jobId: string; limit: number; offset: number }): VideoResultPage {
        queries.push(query);
        return { items: localItems.slice(query.offset, query.offset + query.limit), total: localItems.length };
      },
    };
    const result = await new TrendingService([
      new RecordingTrendingConnector("douyin", [record("douyin", "never", 1)], events),
    ], new MemorySnapshots(), local, () => NOW).discover(
      { scope: "current-topic", searchJobId: "job-42" },
      new AbortController().signal,
    );

    expect(events).toEqual([]);
    expect(queries[0]).toMatchObject({ jobId: "job-42", offset: 0 });
    expect(result.videos.map((item) => item.videoKey)).toEqual(["xiaohongshu:local-b", "douyin:local-a"]);
    expect(result.connectorVersions).toEqual({ douyin: "local-search-job", xiaohongshu: "local-search-job" });
  });

  it("excludes missing, invalid, and out-of-window publication dates from a 24-hour discovery", async () => {
    const localItems = [
      { ...record("douyin", "recent", 20), matchType: "direct-topic" as const, matchedTerms: ["职场"] },
      {
        ...record("douyin", "old", 200),
        publishedAt: "2026-08-14T00:00:00.000Z",
        matchType: "direct-topic" as const,
        matchedTerms: ["职场"],
      },
      { ...record("douyin", "missing", 300), publishedAt: null, matchType: "related" as const, matchedTerms: [] },
      { ...record("douyin", "invalid", 400), publishedAt: "not-a-date", matchType: "related" as const, matchedTerms: [] },
    ];
    const local = {
      listSearchJobResults(): VideoResultPage {
        return { items: localItems, total: localItems.length };
      },
    };

    const result = await new TrendingService([], new MemorySnapshots(), local, () => NOW).discover(
      { scope: "current-topic", searchJobId: "job-42", window: "24h" },
      new AbortController().signal,
    );

    expect(result.videos.map((item) => item.videoKey)).toEqual(["douyin:recent"]);
  });

  it("excludes missing and invalid publication dates from a custom discovery range", async () => {
    const localItems = [
      {
        ...record("douyin", "inside", 20),
        publishedAt: "2026-07-01T00:00:00.000Z",
        matchType: "direct-topic" as const,
        matchedTerms: ["职场"],
      },
      { ...record("douyin", "missing", 300), publishedAt: null, matchType: "related" as const, matchedTerms: [] },
      { ...record("douyin", "invalid", 400), publishedAt: "not-a-date", matchType: "related" as const, matchedTerms: [] },
    ];
    const local = { listSearchJobResults: () => ({ items: localItems, total: localItems.length }) };

    const result = await new TrendingService([], new MemorySnapshots(), local, () => NOW).discover({
      scope: "current-topic",
      searchJobId: "job-42",
      window: "custom",
      startAt: "2026-06-24T00:00:00.000Z",
      endAt: "2026-07-01T00:00:00.000Z",
    }, new AbortController().signal);

    expect(result.videos.map((item) => item.videoKey)).toEqual(["douyin:inside"]);
  });

  it("uses a custom range end as the freshness reference for historical discovery", async () => {
    const historical = {
      ...record("douyin", "historical", 20),
      publishedAt: "2026-07-01T00:00:00.000Z",
      matchType: "direct-topic" as const,
      matchedTerms: ["职场"],
    };
    const local = {
      listSearchJobResults(): VideoResultPage {
        return { items: [historical], total: 1 };
      },
    };

    const result = await new TrendingService([], new MemorySnapshots(), local, () => NOW).discover({
      scope: "current-topic",
      searchJobId: "job-42",
      window: "custom",
      startAt: "2026-06-24T00:00:00.000Z",
      endAt: "2026-07-01T00:00:00.000Z",
    }, new AbortController().signal);

    expect(result.videos[0].freshness).toBe(1);
  });

  it("preserves and persists a reproducible partial snapshot when one platform pauses", async () => {
    const snapshots = new MemorySnapshots();
    const events: string[] = [];
    const pausing = new RecordingTrendingConnector("douyin", [record("douyin", "partial", 50)], events, 1);
    const pausedService = new TrendingService([
      pausing,
      new RecordingTrendingConnector("xiaohongshu", [record("xiaohongshu", "never", 100)], events),
    ], snapshots, noLocalResults(), () => NOW);

    const result = await pausedService.discover({}, new AbortController().signal);

    expect(result.status).toBe("paused");
    expect(result.pausedPlatform).toBe("douyin");
    expect(result.videos.map((item) => item.videoKey)).toEqual(["douyin:partial"]);
    expect(events).toEqual(["douyin:start"]);
    expect(snapshots.saved).toEqual([result]);
  });

  it("stores every normalization candidate and an algorithm version while keeping Top 5 display output", async () => {
    const items = Array.from({ length: 8 }, (_, index) => record("douyin", `candidate-${index}`, index + 1, ["shared"]));
    const service = new TrendingService([
      new RecordingTrendingConnector("douyin", items, []),
      new RecordingTrendingConnector("xiaohongshu", [], []),
    ], new MemorySnapshots(), noLocalResults(), () => NOW);

    const result = await service.discover({}, new AbortController().signal);

    expect(result.videos).toHaveLength(5);
    expect(result.candidateInputs.map((item) => item.platformVideoId)).toEqual(items.map((item) => item.platformVideoId));
    expect(result.algorithmVersion).toBe("trending-ranking-v1");
  });

  it("emits a paused terminal update once only after the partial snapshot is saved and never ranks afterward", async () => {
    const snapshots = new MemorySnapshots();
    const phases: string[] = [];
    const service = new TrendingService([
      new RecordingTrendingConnector("douyin", [record("douyin", "partial-progress", 50)], [], 1),
      new RecordingTrendingConnector("xiaohongshu", [], []),
    ], snapshots, noLocalResults(), () => NOW);

    await service.discover({}, new AbortController().signal, (progress) => {
      phases.push(progress.phase);
      if (progress.phase === "paused") expect(snapshots.saved).toHaveLength(1);
    });

    expect(phases.filter((phase) => phase === "paused")).toHaveLength(1);
    expect(phases).not.toContain("ranking");
  });

  it("stops on abort, preserves collected candidates, and does not start the next connector", async () => {
    const snapshots = new MemorySnapshots();
    const controller = new AbortController();
    const events: string[] = [];
    const first: TrendingConnector = {
      platform: "douyin",
      version: "douyin-visible-v1",
      async *discover() {
        yield record("douyin", "kept", 10);
        controller.abort();
        yield record("douyin", "not-consumed", 20);
      },
    };
    const service = new TrendingService([
      first,
      new RecordingTrendingConnector("xiaohongshu", [record("xiaohongshu", "never", 100)], events),
    ], snapshots, noLocalResults(), () => NOW);

    const result = await service.discover({}, controller.signal);

    expect(result.status).toBe("cancelled");
    expect(result.videos.map((item) => item.videoKey)).toEqual(["douyin:kept"]);
    expect(events).toEqual([]);
    expect(snapshots.saved).toEqual([result]);
  });

  it("turns an onProgress abort at the ranking boundary into a persisted cancelled snapshot", async () => {
    const snapshots = new MemorySnapshots();
    const controller = new AbortController();
    const phases: string[] = [];
    const service = new TrendingService([
      new RecordingTrendingConnector("douyin", [record("douyin", "boundary", 10)], []),
      new RecordingTrendingConnector("xiaohongshu", [], []),
    ], snapshots, noLocalResults(), () => NOW);

    const result = await service.discover({}, controller.signal, (progress) => {
      phases.push(progress.phase);
      if (progress.phase === "ranking") controller.abort();
      if (progress.phase === "cancelled") expect(snapshots.saved).toHaveLength(1);
    });

    expect(result.status).toBe("cancelled");
    expect(snapshots.saved[0].status).toBe("cancelled");
    expect(phases).not.toContain("completed");
    expect(phases.filter((phase) => phase === "cancelled")).toHaveLength(1);
  });
});
