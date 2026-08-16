import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../db/database";
import { VideoRepository } from "../db/video-repository";
import { MockConnector } from "../../src/connectors/mock-connector";
import { SearchService } from "../../src/services/search-service";
import { qualifyingVideo } from "../../tests/fixtures/videos";
import { registerSearchIpc, SEARCH_CHANNELS } from "./search-ipc";

type Handler = (event: IpcEvent, payload: unknown) => unknown;
interface IpcEvent {
  sender: { send(channel: string, payload: unknown): void };
}

describe("search IPC integration", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it("lists only matches associated with the requested current job", async () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-search-ipc-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);

    const priorJob = repository.createSearchJob({
      query: "旧搜索",
      hashtags: [],
      filters: {
        platforms: ["douyin"],
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 50,
      },
    });
    repository.upsertVideo({
      ...qualifyingVideo,
      platformVideoId: "prior-video",
      canonicalUrl: "https://www.douyin.com/video/prior-video",
      title: "旧任务结果",
    });
    repository.completeSearchJob(priorJob.id, "completed");

    const currentMatch = {
      ...qualifyingVideo,
      platformVideoId: "current-match",
      canonicalUrl: "https://www.douyin.com/video/current-match",
      title: "当前命中结果",
    };
    const secondCurrentMatch = {
      ...qualifyingVideo,
      platformVideoId: "current-match-2",
      canonicalUrl: "https://www.douyin.com/video/current-match-2",
      title: "当前第二条命中结果",
    };
    const currentFilterFailure = {
      ...qualifyingVideo,
      platformVideoId: "current-filter-failure",
      canonicalUrl: "https://www.douyin.com/video/current-filter-failure",
      title: "当前扫描但筛选失败",
      followers: 90_000,
    };
    const handlers = new Map<string, Handler>();
    registerSearchIpc({
      ipcMain: {
        handle(channel, handler) {
          handlers.set(channel, handler as Handler);
        },
      },
      searchService: new SearchService(
        [new MockConnector("douyin", [currentMatch, secondCurrentMatch, currentFilterFailure])],
        repository,
        () => new Date("2026-08-16T00:00:00Z"),
      ),
      repository,
    });

    let resolveDone: (() => void) | undefined;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const event: IpcEvent = {
      sender: {
        send(channel, payload) {
          if (channel === SEARCH_CHANNELS.progress && (payload as { done?: boolean }).done) resolveDone?.();
        },
      },
    };
    const request = {
      query: "当前搜索",
      hashtags: [],
      filters: {
        platforms: ["douyin"] as const,
        maxFollowers: 50_000,
        minLikes: 10_000,
        minLikeFollowerRatio: 0.3,
        publishedWithinDays: 90,
        perPlatformLimit: 50,
      },
    };
    const started = await handlers.get(SEARCH_CHANNELS.start)?.(event, request) as { jobId: string };
    await done;

    const page = await handlers.get(SEARCH_CHANNELS.listResults)?.(event, {
      jobId: started.jobId,
      limit: 1,
      offset: 0,
    }) as { items: Array<{ title: string }>; total: number };

    expect(page.total).toBe(2);
    expect(page.items.map((video) => video.title)).toEqual(["当前命中结果"]);
  });
});
