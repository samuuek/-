import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../db/database";
import { VideoRepository } from "../db/video-repository";
import { SearchService } from "../../src/services/search-service";
import { qualifyingVideo } from "../../tests/fixtures/videos";
import type { PlatformConnector, SearchRequest } from "../../src/connectors/platform-connector";
import type { Platform } from "../../src/domain/video";
import { registerSearchIpc, SEARCH_CHANNELS } from "./search-ipc";

type Handler = (event: IpcEvent, payload?: unknown) => unknown;
interface IpcEvent {
  sender: { send(channel: string, payload: unknown): void };
}

const request: SearchRequest = {
  query: "职场成长",
  hashtags: [],
  filters: {
    platforms: ["douyin", "xiaohongshu"],
    maxFollowers: null,
    minLikes: null,
    minLikeFollowerRatio: null,
    publishedWithinDays: null,
    perPlatformLimit: 2,
  },
};

function seedPausedJob(repository: VideoRepository) {
  const job = repository.createSearchJob(request);
  const prior = qualifyingVideo;
  const videoId = repository.upsertVideo(prior);
  repository.recordSearchJobResult(job.id, videoId, true, prior, {
    matchType: "direct-topic",
    matchedTerms: ["职场成长"],
  });
  repository.updateSearchJobProgress(job.id, { scanned: 1, matched: 1 });
  repository.completeSearchJob(job.id, {
    status: "paused",
    reason: {
      code: "verification-required",
      platform: "douyin",
      diagnostic: "douyin-verification-required",
      pageUrl: "https://www.douyin.com/search",
    },
  }, {
    platform: "douyin",
    resumeCursor: { platform: "douyin", uniqueScanned: 1, uniqueMatched: 1 },
    completedPlatforms: [],
    platformStates: { douyin: "paused", xiaohongshu: "pending" },
    stopReason: "verification-required",
    pageUrl: "https://www.douyin.com/search",
    diagnostic: "douyin-verification-required",
    resumable: true,
  });
  return job;
}

function handlersFor(
  repository: VideoRepository,
  connectors: PlatformConnector[],
  focusRecoveryPage: (platform: Platform) => Promise<"focused" | "opened-login"> = async () => "opened-login",
) {
  const handlers = new Map<string, Handler>();
  registerSearchIpc({
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler as Handler);
      },
    },
    searchService: new SearchService(connectors, repository),
    repository,
    sessionManager: { focusRecoveryPage },
    isTrustedSender: () => true,
  });
  return handlers;
}

describe("search recovery IPC", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it("resumes the same paused job, preserves order, and completes the next platform", async () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-resume-ipc-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    const job = seedPausedJob(repository);
    const events: string[] = [];
    const douyin: PlatformConnector = {
      platform: "douyin",
      async checkLogin() {
        events.push("douyin:login");
        return "authenticated";
      },
      async *search() {
        events.push("douyin:search");
        yield { ...qualifyingVideo, likes: 130_000, capturedAt: "2026-08-17T00:00:00.000Z" };
        yield {
          ...qualifyingVideo,
          platformVideoId: "dy-new",
          canonicalUrl: "https://www.douyin.com/video/dy-new",
        };
      },
    };
    const xiaohongshu: PlatformConnector = {
      platform: "xiaohongshu",
      async checkLogin() {
        events.push("xiaohongshu:login");
        return "authenticated";
      },
      async *search() {
        events.push("xiaohongshu:search");
        yield {
          ...qualifyingVideo,
          platform: "xiaohongshu",
          platformVideoId: "xhs-new",
          canonicalUrl: "https://www.xiaohongshu.com/explore/xhs-new",
        };
      },
    };
    const handlers = handlersFor(repository, [douyin, xiaohongshu]);
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const event: IpcEvent = {
      sender: {
        send(channel, payload) {
          if (channel === SEARCH_CHANNELS.progress && (payload as { outcome?: unknown }).outcome != null) resolveDone();
        },
      },
    };

    const resumed = handlers.get(SEARCH_CHANNELS.resume)?.(event, job.id);

    expect(resumed).toEqual({ status: "resumed", jobId: job.id });
    expect(database.prepare("SELECT COUNT(*) AS count FROM search_jobs").get()).toEqual({ count: 1 });
    await done;
    expect(events).toEqual(["douyin:login", "douyin:search", "xiaohongshu:login", "xiaohongshu:search"]);
    expect(database.prepare("SELECT status, scanned_count, matched_count FROM search_jobs WHERE id = ?").get(job.id))
      .toEqual({ status: "completed", scanned_count: 3, matched_count: 3 });
    expect(repository.listSearchJobResults({ jobId: job.id, limit: 10, offset: 0 }).items
      .map((record) => record.platformVideoId)).toEqual(["video-001", "dy-new", "xhs-new"]);
    expect(repository.findLatestPausedSearchJob()).toBeNull();
  });

  it("loads a safe latest recovery notice after restart and keeps it when authentication is still expired", async () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-latest-recovery-ipc-"));
    const filePath = join(directory, "radar.sqlite");
    let database = openDatabase(filePath);
    let repository = new VideoRepository(database);
    const job = seedPausedJob(repository);
    database.close();
    database = openDatabase(filePath);
    repository = new VideoRepository(database);
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const expired: PlatformConnector = {
      platform: "douyin",
      async checkLogin() { return "expired"; },
      async *search() {},
    };
    const handlers = handlersFor(repository, [expired]);
    const terminalEvents: unknown[] = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const event: IpcEvent = {
      sender: {
        send(channel, payload) {
          if (channel === SEARCH_CHANNELS.progress && (payload as { outcome?: unknown }).outcome != null) {
            terminalEvents.push(payload);
            resolveDone();
          }
        },
      },
    };

    const latest = handlers.get(SEARCH_CHANNELS.latestRecovery)?.(event, undefined);

    expect(latest).toEqual({
      jobId: job.id,
      platform: "douyin",
      reason: "verification-required",
      scanned: 1,
      matched: 1,
      preservedCount: 1,
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-verification-required",
      resumable: true,
    });
    expect(JSON.stringify(latest)).not.toContain("职场成长");
    expect(handlers.get(SEARCH_CHANNELS.resume)?.(event, job.id)).toEqual({ status: "resumed", jobId: job.id });
    await done;
    expect(terminalEvents).toHaveLength(1);
    expect(repository.findLatestPausedSearchJob()?.id).toBe(job.id);
  });

  it("opens the managed recovery window for the stored platform without exposing a URL", async () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-open-recovery-ipc-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    const job = seedPausedJob(repository);
    const focused: string[] = [];
    const handlers = handlersFor(repository, [], async (platform) => {
      focused.push(platform);
      return "focused" as const;
    });
    const event: IpcEvent = { sender: { send() {} } };

    const result = await handlers.get(SEARCH_CHANNELS.openRecoveryWindow)?.(event, job.id);

    expect(result).toEqual({ status: "focused" });
    expect(focused).toEqual(["douyin"]);
    expect(JSON.stringify(result)).not.toContain("https://");
  });

  it("returns not-resumable for a failed diagnostic checkpoint", () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-failed-recovery-ipc-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    const job = repository.createSearchJob({ ...request, filters: { ...request.filters, platforms: ["douyin"] } });
    repository.completeSearchJob(job.id, {
      status: "failed",
      reason: {
        code: "platform-error",
        platform: "douyin",
        diagnostic: "douyin-search-card-selector-missing",
        pageUrl: "https://www.douyin.com/search",
      },
    }, {
      platform: "douyin",
      resumeCursor: { platform: "douyin", uniqueScanned: 0, uniqueMatched: 0 },
      completedPlatforms: [],
      platformStates: { douyin: "failed", xiaohongshu: "skipped" },
      stopReason: "unsupported-page",
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-search-card-selector-missing",
      resumable: false,
    });
    const handlers = handlersFor(repository, []);
    const event: IpcEvent = { sender: { send() {} } };

    expect(handlers.get(SEARCH_CHANNELS.resume)?.(event, job.id)).toEqual({ status: "not-resumable" });
    expect(handlers.get(SEARCH_CHANNELS.latestRecovery)?.(event, undefined)).toBeNull();
  });
});
