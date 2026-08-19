import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorPauseError } from "../../electron/browser/browser-policy";
import { openDatabase } from "../../electron/db/database";
import { VideoRepository } from "../../electron/db/video-repository";
import type { Platform, VideoRecord } from "../domain/video";
import type { PlatformConnector, PlatformSearchCursor, SearchRequest } from "../connectors/platform-connector";
import { SearchService } from "./search-service";
import { qualifyingVideo } from "../../tests/fixtures/videos";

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

function createRepository() {
  const dir = mkdtempSync(join(tmpdir(), "radar-live-recovery-"));
  const db = openDatabase(join(dir, "radar.sqlite"));
  return { db, dir, repository: new VideoRepository(db) };
}

function recordFor(platform: Platform, id: string): VideoRecord {
  return {
    ...qualifyingVideo,
    platform,
    platformVideoId: id,
    canonicalUrl: platform === "douyin"
      ? `https://www.douyin.com/video/${id}`
      : `https://www.xiaohongshu.com/explore/${id}`,
  };
}

function authenticatedConnector(
  platform: Platform,
  search: (signal: AbortSignal, cursor?: PlatformSearchCursor) => AsyncIterable<VideoRecord>,
  events: string[],
): PlatformConnector {
  return {
    platform,
    async checkLogin() {
      events.push(`${platform}:login`);
      return "authenticated";
    },
    search(_request, signal, cursor) {
      events.push(`${platform}:search`);
      return search(signal, cursor);
    },
  };
}

describe("live search recovery", () => {
  const databases: Array<ReturnType<typeof createRepository>> = [];

  afterEach(() => {
    for (const { db, dir } of databases.splice(0)) {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves records and stops before the next platform on a verification pause", async () => {
    const database = createRepository();
    databases.push(database);
    const events: string[] = [];
    const douyin = authenticatedConnector("douyin", async function* () {
      yield recordFor("douyin", "dy-prior");
      throw new ConnectorPauseError("verification-required", {
        platform: "douyin",
        diagnostic: "douyin-verification-required",
        pageUrl: "https://www.douyin.com/search",
      });
    }, events);
    const xiaohongshu = authenticatedConnector("xiaohongshu", async function* () {
      yield recordFor("xiaohongshu", "xhs-never");
    }, events);
    const job = database.repository.createSearchJob(request);
    const service = new SearchService([douyin, xiaohongshu], database.repository);

    const summary = await service.run(
      request,
      new AbortController().signal,
      undefined,
      (record, matched, videoId, metadata) => {
        database.repository.recordSearchJobResult(job.id, videoId, matched, record, metadata);
      },
    );

    expect(summary).toMatchObject({
      scanned: 1,
      matched: 1,
      completedPlatforms: [],
      pausedPlatforms: ["douyin"],
      outcome: {
        status: "paused",
        reason: {
          code: "verification-required",
          platform: "douyin",
          diagnostic: "douyin-verification-required",
          pageUrl: "https://www.douyin.com/search",
        },
      },
      recovery: {
        platform: "douyin",
        resumeCursor: { platform: "douyin", uniqueScanned: 1, uniqueMatched: 1 },
        completedPlatforms: [],
        platformStates: { douyin: "paused", xiaohongshu: "pending" },
        stopReason: "verification-required",
        resumable: true,
      },
    });
    expect(events).toEqual(["douyin:login", "douyin:search"]);
    expect(database.repository.listSearchJobResults({ jobId: job.id, limit: 10, offset: 0 }).items)
      .toMatchObject([{ platformVideoId: "dy-prior" }]);
  });

  it("stops before the next platform when login is expired", async () => {
    const database = createRepository();
    databases.push(database);
    const events: string[] = [];
    const expired: PlatformConnector = {
      platform: "douyin",
      async checkLogin() {
        events.push("douyin:login");
        return "expired";
      },
      async *search() {
        events.push("douyin:search");
      },
    };
    const next = authenticatedConnector("xiaohongshu", async function* () {
      yield recordFor("xiaohongshu", "xhs-never");
    }, events);
    const service = new SearchService([expired, next], database.repository);

    const summary = await service.run(request, new AbortController().signal);

    expect(summary).toMatchObject({
      outcome: { status: "paused", reason: { code: "login-expired", platform: "douyin" } },
      recovery: {
        platform: "douyin",
        stopReason: "login-expired",
        resumable: true,
        platformStates: { douyin: "paused", xiaohongshu: "pending" },
      },
    });
    expect(events).toEqual(["douyin:login"]);
  });

  it("resumes the same job from the paused platform without recounting duplicates, then starts the next platform", async () => {
    const database = createRepository();
    databases.push(database);
    const job = database.repository.createSearchJob(request);
    const prior = recordFor("douyin", "dy-prior");
    const priorId = database.repository.upsertVideo(prior);
    database.repository.recordSearchJobResult(job.id, priorId, true, prior, {
      matchType: "direct-topic",
      matchedTerms: ["职场成长"],
    });
    database.repository.updateSearchJobProgress(job.id, { scanned: 1, matched: 1 });
    const checkpoint = {
      platform: "douyin" as const,
      resumeCursor: { platform: "douyin" as const, uniqueScanned: 1, uniqueMatched: 1 },
      completedPlatforms: [] as Platform[],
      platformStates: { douyin: "paused" as const, xiaohongshu: "pending" as const },
      stopReason: "verification-required" as const,
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-verification-required" as const,
      resumable: true,
    };
    database.repository.completeSearchJob(job.id, {
      status: "paused",
      reason: { code: "verification-required", platform: "douyin" },
    }, checkpoint);
    const restored = database.repository.loadSearchJobForResume(job.id);
    expect(restored).not.toBeNull();
    const events: string[] = [];
    let receivedCursor: PlatformSearchCursor | undefined;
    const douyin = authenticatedConnector("douyin", async function* (_signal, cursor) {
      receivedCursor = cursor;
      yield { ...prior, likes: (prior.likes ?? 0) + 1, capturedAt: "2026-08-17T00:00:00.000Z" };
      yield recordFor("douyin", "dy-new");
    }, events);
    const xiaohongshu = authenticatedConnector("xiaohongshu", async function* () {
      yield recordFor("xiaohongshu", "xhs-new");
    }, events);
    const service = new SearchService([douyin, xiaohongshu], database.repository);

    const summary = await service.run(
      restored!.request,
      new AbortController().signal,
      undefined,
      (record, matched, videoId, metadata) => {
        database.repository.recordSearchJobResult(job.id, videoId, matched, record, metadata);
      },
      {
        startedAt: new Date(restored!.createdAt),
        recovery: restored!.recovery,
        existingResults: restored!.results,
      },
    );

    expect(summary).toMatchObject({
      scanned: 3,
      matched: 3,
      completedPlatforms: ["douyin", "xiaohongshu"],
      outcome: { status: "completed", reason: null },
      recovery: null,
    });
    expect(events).toEqual([
      "douyin:login",
      "douyin:search",
      "xiaohongshu:login",
      "xiaohongshu:search",
    ]);
    expect(receivedCursor).toEqual({
      platform: "douyin",
      uniqueScanned: 1,
      uniqueMatched: 1,
      seenKeys: ["id:dy-prior"],
    });
    expect(database.repository.listSearchJobResults({ jobId: job.id, limit: 10, offset: 0 }).items
      .map((record) => record.platformVideoId)).toEqual(["dy-prior", "dy-new", "xhs-new"]);
  });

  it("does not rerun a completed platform while resuming a later platform", async () => {
    const database = createRepository();
    databases.push(database);
    const events: string[] = [];
    const douyin = authenticatedConnector("douyin", async function* () {
      yield recordFor("douyin", "dy-never");
    }, events);
    const xiaohongshu = authenticatedConnector("xiaohongshu", async function* () {
      yield recordFor("xiaohongshu", "xhs-resumed");
    }, events);
    const service = new SearchService([douyin, xiaohongshu], database.repository);

    const summary = await service.run(
      request,
      new AbortController().signal,
      undefined,
      undefined,
      {
        startedAt: new Date(),
        recovery: {
          platform: "xiaohongshu",
          resumeCursor: { platform: "xiaohongshu", uniqueScanned: 0, uniqueMatched: 0 },
          completedPlatforms: ["douyin"],
          platformStates: { douyin: "completed", xiaohongshu: "paused" },
          stopReason: "verification-required",
          pageUrl: "https://www.xiaohongshu.com/search_result",
          diagnostic: "xiaohongshu-verification-required",
          resumable: true,
        },
        existingResults: [],
      },
    );

    expect(summary.completedPlatforms).toEqual(["douyin", "xiaohongshu"]);
    expect(events).toEqual(["xiaohongshu:login", "xiaohongshu:search"]);
  });

  it("rejects a resume cursor whose unique counts do not match stored job results", async () => {
    const database = createRepository();
    databases.push(database);
    const service = new SearchService([], database.repository);

    await expect(service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"] } },
      new AbortController().signal,
      undefined,
      undefined,
      {
        startedAt: new Date(),
        recovery: {
          platform: "douyin",
          resumeCursor: { platform: "douyin", uniqueScanned: 2, uniqueMatched: 1 },
          completedPlatforms: [],
          platformStates: { douyin: "paused", xiaohongshu: "skipped" },
          stopReason: "verification-required",
          pageUrl: "https://www.douyin.com/search",
          diagnostic: "douyin-verification-required",
          resumable: true,
        },
        existingResults: [],
      },
    )).rejects.toThrow("Resume cursor counts do not match stored results");
  });

  it("turns unsupported page drift into a sanitized non-resumable failure", async () => {
    const database = createRepository();
    databases.push(database);
    const connector = authenticatedConnector("douyin", async function* () {
      throw new ConnectorPauseError("unsupported-page", {
        platform: "douyin",
        diagnostic: "douyin-search-card-selector-missing",
        pageUrl: "https://www.douyin.com/search",
      });
    }, []);
    const service = new SearchService([connector], database.repository);

    const summary = await service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"] } },
      new AbortController().signal,
    );

    expect(summary).toMatchObject({
      outcome: {
        status: "failed",
        reason: {
          code: "platform-error",
          platform: "douyin",
          diagnostic: "douyin-search-card-selector-missing",
          pageUrl: "https://www.douyin.com/search",
        },
      },
      recovery: {
        platform: "douyin",
        stopReason: "unsupported-page",
        diagnostic: "douyin-search-card-selector-missing",
        resumable: false,
      },
    });
  });

  it("never returns recovery state for a cancelled search", async () => {
    const database = createRepository();
    databases.push(database);
    const controller = new AbortController();
    const connector = authenticatedConnector("douyin", async function* () {
      controller.abort();
      const error = new Error("cancelled");
      error.name = "AbortError";
      throw error;
    }, []);
    const service = new SearchService([connector], database.repository);

    const summary = await service.run(
      { ...request, filters: { ...request.filters, platforms: ["douyin"] } },
      controller.signal,
    );

    expect(summary).toMatchObject({ outcome: { status: "cancelled" }, recovery: null });
  });
});
