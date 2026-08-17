import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../electron/db/database";
import { VideoRepository } from "../../electron/db/video-repository";
import { MockConnector } from "../connectors/mock-connector";
import type { PlatformConnector, SearchRequest } from "../connectors/platform-connector";
import { SearchService } from "./search-service";
import { qualifyingVideo } from "../../tests/fixtures/videos";

function createRepository() {
  const dir = mkdtempSync(join(tmpdir(), "radar-search-"));
  const db = openDatabase(join(dir, "radar.sqlite"));
  return { db, dir, repository: new VideoRepository(db) };
}

const request: SearchRequest = {
  query: "职场成长",
  hashtags: ["工作汇报"],
  filters: {
    platforms: ["douyin", "xiaohongshu"],
    maxFollowers: 50_000,
    minLikes: 10_000,
    minLikeFollowerRatio: 0.3,
    publishedWithinDays: null,
    perPlatformLimit: 2,
  },
};

class RecordingConnector implements PlatformConnector {
  readonly platform;

  constructor(
    platform: PlatformConnector["platform"],
    private readonly records: readonly typeof qualifyingVideo[],
    private readonly events: string[],
  ) {
    this.platform = platform;
  }

  async checkLogin(signal: AbortSignal): Promise<"authenticated"> {
    expect(signal.aborted).toBe(false);
    this.events.push(`${this.platform}:login`);
    return "authenticated";
  }

  async *search(_request: SearchRequest, signal: AbortSignal) {
    this.events.push(`${this.platform}:search:start`);
    for (const record of this.records) {
      expect(signal.aborted).toBe(false);
      yield { ...record, platform: this.platform };
    }
    this.events.push(`${this.platform}:search:end`);
  }
}

describe("SearchService", () => {
  const databases: Array<ReturnType<typeof createRepository>> = [];

  afterEach(() => {
    for (const { db, dir } of databases.splice(0)) {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("has a deterministic mock connector record order", async () => {
    const first = qualifyingVideo;
    const second = { ...qualifyingVideo, platformVideoId: "video-002", canonicalUrl: "https://www.douyin.com/video/video-002" };
    const connector = new MockConnector("douyin", [first, second]);
    const records = [];

    for await (const record of connector.search(request, new AbortController().signal)) {
      records.push(record.platformVideoId);
    }

    expect(records).toEqual(["video-001", "video-002"]);
  });

  it("runs selected connectors serially, persists duplicate records once, and reports matching scans", async () => {
    const database = createRepository();
    databases.push(database);
    const events: string[] = [];
    const douyin = new RecordingConnector("douyin", [qualifyingVideo, qualifyingVideo], events);
    const xiaohongshu = new RecordingConnector(
      "xiaohongshu",
      [{ ...qualifyingVideo, platformVideoId: "xhs-001", canonicalUrl: "https://www.xiaohongshu.com/explore/xhs-001" }],
      events,
    );
    const progress: string[] = [];
    const service = new SearchService([douyin, xiaohongshu], database.repository, () => new Date("2026-08-16T00:00:00Z"));

    const summary = await service.run(request, new AbortController().signal, (update) => {
      progress.push(`${update.platform}:${update.phase}:${update.scanned}:${update.matched}`);
    });

    expect(events).toEqual([
      "douyin:login",
      "douyin:search:start",
      "douyin:search:end",
      "xiaohongshu:login",
      "xiaohongshu:search:start",
      "xiaohongshu:search:end",
    ]);
    expect(database.repository.listVideos({ limit: 10, offset: 0 })).toHaveLength(2);
    expect(summary).toMatchObject({ scanned: 2, matched: 2, outcome: { status: "completed", reason: null } });
    expect(progress).toContain("douyin:checking-login:0:0");
    expect(progress).toContain("xiaohongshu:complete:2:2");
  });

  it("caps each connector independently", async () => {
    const database = createRepository();
    databases.push(database);
    const connector = new MockConnector("douyin", [
      qualifyingVideo,
      { ...qualifyingVideo, platformVideoId: "video-002", canonicalUrl: "https://www.douyin.com/video/video-002" },
      { ...qualifyingVideo, platformVideoId: "video-003", canonicalUrl: "https://www.douyin.com/video/video-003" },
    ]);
    const service = new SearchService([connector], database.repository, () => new Date("2026-08-16T00:00:00Z"));

    const summary = await service.run({ ...request, filters: { ...request.filters, platforms: ["douyin"], perPlatformLimit: 2 } }, new AbortController().signal);

    expect(summary).toMatchObject({ scanned: 2, matched: 2, outcome: { status: "completed", reason: null } });
    expect(database.repository.listVideos({ limit: 10, offset: 0 })).toHaveLength(2);
  });

  it("does not pull records beyond a platform's cap", async () => {
    const database = createRepository();
    databases.push(database);
    let yielded = 0;
    const connector: PlatformConnector = {
      platform: "douyin",
      async checkLogin() {
        return "authenticated";
      },
      async *search() {
        for (const platformVideoId of ["video-001", "video-002", "video-003"]) {
          yielded += 1;
          yield { ...qualifyingVideo, platformVideoId, canonicalUrl: `https://www.douyin.com/video/${platformVideoId}` };
        }
      },
    };
    const service = new SearchService([connector], database.repository);

    await service.run({ ...request, filters: { ...request.filters, platforms: ["douyin"], perPlatformLimit: 2 } }, new AbortController().signal);

    expect(yielded).toBe(2);
  });

  it("rejects a request with neither a query nor a hashtag", async () => {
    const database = createRepository();
    databases.push(database);
    const service = new SearchService([], database.repository);

    await expect(service.run({ ...request, query: "  ", hashtags: [" "] }, new AbortController().signal)).rejects.toThrow(
      "A query or hashtag is required",
    );
  });

  it("pauses an expired platform without scanning its records", async () => {
    const database = createRepository();
    databases.push(database);
    const connector = new MockConnector("douyin", [qualifyingVideo], "expired");
    const progress: string[] = [];
    const service = new SearchService([connector], database.repository);

    const summary = await service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"] } },
      new AbortController().signal,
      (update) => progress.push(update.phase),
    );

    expect(summary).toMatchObject({
      scanned: 0,
      matched: 0,
      pausedPlatforms: ["douyin"],
      outcome: { status: "paused", reason: { code: "login-expired", platform: "douyin" } },
    });
    expect(database.repository.listVideos({ limit: 10, offset: 0 })).toHaveLength(0);
    expect(progress).toContain("paused");
  });

  it("returns a cancelled summary when a connector raises AbortError", async () => {
    const database = createRepository();
    databases.push(database);
    const connector: PlatformConnector = {
      platform: "douyin",
      async checkLogin() {
        const error = new Error("Search aborted");
        error.name = "AbortError";
        throw error;
      },
      async *search() {},
    };
    const service = new SearchService([connector], database.repository);

    const summary = await service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"] } },
      new AbortController().signal,
    );

    expect(summary).toMatchObject({
      scanned: 0,
      matched: 0,
      outcome: { status: "cancelled", reason: { code: "cancelled-by-user" } },
    });
  });

  it("keeps a record yielded by an in-flight next call after cancellation", async () => {
    const database = createRepository();
    databases.push(database);
    const controller = new AbortController();
    let releaseNext!: () => void;
    const nextStarted = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });
    const connector: PlatformConnector = {
      platform: "douyin",
      async checkLogin() {
        return "authenticated";
      },
      async *search() {
        releaseNext();
        await new Promise<void>((resolve) => {
          releaseNext = resolve;
        });
        yield qualifyingVideo;
      },
    };
    const service = new SearchService([connector], database.repository);
    const search = service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"] } },
      controller.signal,
    );

    await nextStarted;
    controller.abort();
    releaseNext();

    const summary = await search;

    expect(summary).toMatchObject({
      scanned: 1,
      matched: 1,
      outcome: { status: "cancelled", reason: { code: "cancelled-by-user" } },
    });
    expect(database.repository.listVideos({ limit: 10, offset: 0 })).toHaveLength(1);
  });

  it("stops before starting the next platform when aborted", async () => {
    const database = createRepository();
    databases.push(database);
    const events: string[] = [];
    const controller = new AbortController();
    const douyin = new RecordingConnector("douyin", [qualifyingVideo], events);
    const xiaohongshu = new RecordingConnector("xiaohongshu", [qualifyingVideo], events);
    const service = new SearchService([douyin, xiaohongshu], database.repository);

    const summary = await service.run(request, controller.signal, (update) => {
      if (update.platform === "douyin" && update.phase === "searching" && update.scanned === 1) {
        controller.abort();
      }
    });

    expect(summary).toMatchObject({
      scanned: 1,
      matched: 1,
      completedPlatforms: [],
      outcome: { status: "cancelled", reason: { code: "cancelled-by-user" } },
    });
    expect(database.repository.listVideos({ limit: 10, offset: 0 })).toHaveLength(1);
    expect(events).toContain("douyin:search:start");
    expect(events).not.toContain("xiaohongshu:login");
  });

  it("counts a video once and promotes it when a later duplicate starts matching", async () => {
    const database = createRepository();
    databases.push(database);
    const connector = new MockConnector("douyin", [
      { ...qualifyingVideo, followers: 90_000 },
      { ...qualifyingVideo, followers: 40_000, capturedAt: "2026-08-16T12:00:00Z" },
      { ...qualifyingVideo, followers: 40_000, capturedAt: "2026-08-16T13:00:00Z" },
    ]);
    const observed: Array<{ matched: boolean; videoId: number }> = [];
    const service = new SearchService([connector], database.repository);

    const summary = await service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"], perPlatformLimit: 3 } },
      new AbortController().signal,
      undefined,
      (_record, matched, videoId) => observed.push({ matched, videoId }),
    );

    expect(summary).toMatchObject({ scanned: 1, matched: 1 });
    expect(observed).toEqual([
      { matched: false, videoId: observed[0]?.videoId },
      { matched: true, videoId: observed[0]?.videoId },
      { matched: true, videoId: observed[0]?.videoId },
    ]);
  });

  it("classifies exact topic, hashtag, and related connector results with exact matched terms", async () => {
    const database = createRepository();
    databases.push(database);
    const connector = new MockConnector("douyin", [
      { ...qualifyingVideo, title: "职场成长的表达", hashtags: ["工作汇报"] },
      {
        ...qualifyingVideo,
        platformVideoId: "video-002",
        canonicalUrl: "https://www.douyin.com/video/video-002",
        title: "表达技巧",
        body: "更清楚地沟通",
        hashtags: ["工作汇报"],
      },
      {
        ...qualifyingVideo,
        platformVideoId: "video-003",
        canonicalUrl: "https://www.douyin.com/video/video-003",
        title: "表达技巧",
        body: null,
        hashtags: ["沟通"],
      },
    ]);
    const metadata: unknown[] = [];
    const service = new SearchService([connector], database.repository);

    await service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"], perPlatformLimit: 3 } },
      new AbortController().signal,
      undefined,
      (_record, _matched, _videoId, match) => metadata.push(match),
    );

    expect(metadata).toEqual([
      { matchType: "direct-topic", matchedTerms: ["职场成长", "#工作汇报"] },
      { matchType: "hashtag", matchedTerms: ["#工作汇报"] },
      { matchType: "related", matchedTerms: [] },
    ]);
  });

  it("classifies a plain topic found only in source hashtags as a hashtag match", async () => {
    const database = createRepository();
    databases.push(database);
    const connector = new MockConnector("douyin", [{
      ...qualifyingVideo,
      title: "表达技巧",
      body: "更清楚地沟通",
      hashtags: ["职场成长"],
    }]);
    const metadata: unknown[] = [];
    const service = new SearchService([connector], database.repository);

    await service.run(
      { ...request, hashtags: [], filters: { ...request.filters, platforms: ["douyin"] } },
      new AbortController().signal,
      undefined,
      (_record, _matched, _videoId, match) => metadata.push(match),
    );

    expect(metadata).toEqual([{ matchType: "hashtag", matchedTerms: ["#职场成长"] }]);
  });

  it("returns a sanitized failed outcome without connector secrets", async () => {
    const database = createRepository();
    databases.push(database);
    const connector: PlatformConnector = {
      platform: "douyin",
      async checkLogin() {
        return "authenticated";
      },
      async *search() {
        throw new Error("cookie=session-secret <html>private page</html>");
      },
    };
    const service = new SearchService([connector], database.repository);

    const summary = await service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"] } },
      new AbortController().signal,
    );

    expect(summary.outcome).toEqual({
      status: "failed",
      reason: {
        code: "platform-error",
        platform: "douyin",
        diagnostic: "douyin-platform-error",
        pageUrl: null,
      },
    });
    expect(JSON.stringify(summary)).not.toContain("session-secret");
    expect(JSON.stringify(summary)).not.toContain("<html>");
  });
});
