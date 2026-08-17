import { afterEach, describe, expect, it, vi } from "vitest";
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
  senderFrame?: object;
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
    repository.completeSearchJob(priorJob.id, { status: "completed", reason: null });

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
        [new MockConnector("douyin", [currentMatch, currentMatch, secondCurrentMatch, currentFilterFailure])],
        repository,
        () => new Date("2026-08-16T00:00:00Z"),
      ),
      repository,
      sessionManager: { focusRecoveryPage: async () => "opened-login" },
      isTrustedSender: () => true,
    });

    let resolveDone: (() => void) | undefined;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const event: IpcEvent = {
      sender: {
        send(channel, payload) {
          if (channel === SEARCH_CHANNELS.progress && (payload as { outcome?: unknown }).outcome != null) resolveDone?.();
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
    expect(database.prepare("SELECT scanned_count, matched_count FROM search_jobs WHERE id = ?").get(started.jobId)).toEqual({
      scanned_count: 3,
      matched_count: page.total,
    });
  });

  it("rejects every search channel from an untrusted frame before side effects", async () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-search-ipc-trust-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    const handlers = new Map<string, Handler>();
    registerSearchIpc({
      ipcMain: {
        handle(channel, handler) {
          handlers.set(channel, handler as Handler);
        },
      },
      searchService: new SearchService([], repository),
      repository,
      sessionManager: { focusRecoveryPage: async () => "opened-login" },
      isTrustedSender: () => false,
    });
    const untrustedEvent: IpcEvent = { sender: { send() {} }, senderFrame: {} };
    const validRequest = {
      query: "当前搜索",
      hashtags: [],
      filters: {
        platforms: ["douyin"] as const,
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 50,
      },
    };

    expect(() => handlers.get(SEARCH_CHANNELS.start)?.(untrustedEvent, validRequest)).toThrow("Unauthorized IPC sender");
    expect(() => handlers.get(SEARCH_CHANNELS.cancel)?.(untrustedEvent, "00000000-0000-4000-8000-000000000000")).toThrow("Unauthorized IPC sender");
    expect(() => handlers.get(SEARCH_CHANNELS.resume)?.(untrustedEvent, "00000000-0000-4000-8000-000000000000")).toThrow("Unauthorized IPC sender");
    expect(() => handlers.get(SEARCH_CHANNELS.latestRecovery)?.(untrustedEvent, undefined)).toThrow("Unauthorized IPC sender");
    expect(() => handlers.get(SEARCH_CHANNELS.openRecoveryWindow)?.(untrustedEvent, "00000000-0000-4000-8000-000000000000")).toThrow("Unauthorized IPC sender");
    expect(() => handlers.get(SEARCH_CHANNELS.listResults)?.(untrustedEvent, { limit: 10, offset: 0 })).toThrow("Unauthorized IPC sender");
    expect(database.prepare("SELECT COUNT(*) AS count FROM search_jobs").get()).toEqual({ count: 0 });
  });

  it("returns a typed busy result when a second valid start arrives while one search is active", async () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-search-ipc-busy-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    let releaseSearch!: () => void;
    const searchBlocked = new Promise<void>((resolve) => { releaseSearch = resolve; });
    let connectorStarts = 0;
    const connector = {
      platform: "douyin" as const,
      async checkLogin() {
        return "authenticated" as const;
      },
      async *search() {
        connectorStarts += 1;
        await searchBlocked;
        yield qualifyingVideo;
      },
    };
    const handlers = new Map<string, Handler>();
    registerSearchIpc({
      ipcMain: {
        handle(channel, handler) {
          handlers.set(channel, handler as Handler);
        },
      },
      searchService: new SearchService([connector], repository),
      repository,
      sessionManager: { focusRecoveryPage: async () => "opened-login" },
      isTrustedSender: () => true,
    });
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const event: IpcEvent = {
      sender: {
        send(channel, payload) {
          if (channel === SEARCH_CHANNELS.progress && (payload as { outcome?: unknown }).outcome != null) resolveDone();
        },
      },
    };
    const request = {
      query: "当前搜索",
      hashtags: [],
      filters: {
        platforms: ["douyin"] as const,
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 50,
      },
    };

    const first = handlers.get(SEARCH_CHANNELS.start)?.(event, request) as { status: string; jobId: string };
    const second = handlers.get(SEARCH_CHANNELS.start)?.(event, request);

    expect(first).toMatchObject({ status: "started", jobId: expect.any(String) });
    expect(second).toEqual({ status: "busy", activeJobId: first.jobId });
    expect(connectorStarts).toBe(0);
    expect(database.prepare("SELECT COUNT(*) AS count FROM search_jobs").get()).toEqual({ count: 1 });

    await Promise.resolve();
    expect(connectorStarts).toBe(1);
    releaseSearch();
    await done;
  });

  it.each([
    { name: "destroyed", isDestroyed: () => true, throwFirstSend: false },
    { name: "send-failed", isDestroyed: () => false, throwFirstSend: true },
  ])("completes business state when the renderer is $name", async ({ isDestroyed, throwFirstSend }) => {
    const directory = mkdtempSync(join(tmpdir(), "radar-search-ipc-renderer-gone-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    const handlers = new Map<string, Handler>();
    registerSearchIpc({
      ipcMain: { handle: (channel, handler) => { handlers.set(channel, handler as Handler); } },
      searchService: new SearchService([new MockConnector("douyin", [qualifyingVideo])], repository),
      repository,
      sessionManager: { focusRecoveryPage: async () => "opened-login" },
      isTrustedSender: () => true,
    });
    const send = vi.fn(() => undefined);
    if (throwFirstSend) send.mockImplementationOnce(() => { throw new Error("renderer closed during send"); });
    let resolveTerminal!: () => void;
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    const originalComplete = repository.completeSearchJob.bind(repository);
    const complete = vi.spyOn(repository, "completeSearchJob");
    complete.mockImplementation((...args) => {
      const result = originalComplete(...args);
      resolveTerminal();
      return result;
    });
    const event = { sender: { send, isDestroyed } } as unknown as IpcEvent;

    const started = handlers.get(SEARCH_CHANNELS.start)?.(event, {
      query: "职场成长",
      hashtags: [],
      filters: {
        platforms: ["douyin"],
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 3,
      },
    }) as { jobId: string };
    await terminal;

    expect(database.prepare("SELECT status FROM search_jobs WHERE id = ?").get(started.jobId))
      .toEqual({ status: "completed" });
    if (isDestroyed()) expect(send).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "paused",
      connector: new MockConnector("douyin", [], "expired"),
      expected: {
        status: "paused",
        reason: {
          code: "login-expired",
          platform: "douyin",
          diagnostic: "douyin-login-expired",
          pageUrl: null,
        },
      },
    },
    {
      name: "failed",
      connector: {
        platform: "douyin" as const,
        async checkLogin() { return "authenticated" as const; },
        async *search() { throw new Error("cookie=secret-token <html>private</html>"); },
      },
      expected: {
        status: "failed",
        reason: {
          code: "platform-error",
          platform: "douyin",
          diagnostic: "douyin-platform-error",
          pageUrl: null,
        },
      },
    },
  ])("persists and emits a sanitized typed $name outcome", async ({ connector, expected }) => {
    const directory = mkdtempSync(join(tmpdir(), "radar-search-ipc-outcome-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    const handlers = new Map<string, Handler>();
    registerSearchIpc({
      ipcMain: {
        handle(channel, handler) {
          handlers.set(channel, handler as Handler);
        },
      },
      searchService: new SearchService([connector], repository),
      repository,
      sessionManager: { focusRecoveryPage: async () => "opened-login" },
      isTrustedSender: () => true,
    });
    let terminalEvent: { jobId: string; outcome: unknown } | undefined;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const event: IpcEvent = {
      sender: {
        send(channel, payload) {
          const progress = payload as { outcome?: unknown };
          if (channel === SEARCH_CHANNELS.progress && progress.outcome !== null && progress.outcome !== undefined) {
            terminalEvent = payload as { jobId: string; outcome: unknown };
            resolveDone();
          }
        },
      },
    };
    const started = handlers.get(SEARCH_CHANNELS.start)?.(event, {
      query: "当前搜索",
      hashtags: [],
      filters: {
        platforms: ["douyin"] as const,
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 50,
      },
    }) as { status: "started"; jobId: string };
    await done;

    expect(terminalEvent?.outcome).toEqual(expected);
    const persisted = database.prepare("SELECT status, terminal_reason FROM search_jobs WHERE id = ?").get(started.jobId) as {
      status: string;
      terminal_reason: string;
    };
    expect(persisted.status).toBe(expected.status);
    expect(JSON.parse(persisted.terminal_reason)).toEqual(expected.reason);
    expect(JSON.stringify({ terminalEvent, persisted })).not.toContain("secret-token");
    expect(JSON.stringify({ terminalEvent, persisted })).not.toContain("<html>");
  });

  it("shutdown blocks new jobs, aborts the active search, and waits for its terminal write", async () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-search-ipc-shutdown-"));
    const database = openDatabase(join(directory, "radar.sqlite"));
    cleanups.push(() => {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = new VideoRepository(database);
    let signalStarted!: () => void;
    const startedSearching = new Promise<void>((resolve) => { signalStarted = resolve; });
    const connector = {
      platform: "douyin" as const,
      async checkLogin() { return "authenticated" as const; },
      async *search(_request: unknown, signal: AbortSignal) {
        signalStarted();
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const error = new Error("cancelled for shutdown");
            error.name = "AbortError";
            reject(error);
          }, { once: true });
        });
      },
    };
    const handlers = new Map<string, Handler>();
    const lifecycle = registerSearchIpc({
      ipcMain: { handle: (channel, handler) => { handlers.set(channel, handler as Handler); } },
      searchService: new SearchService([connector], repository),
      repository,
      sessionManager: { focusRecoveryPage: async () => "opened-login" },
      isTrustedSender: () => true,
    });
    const event: IpcEvent = { sender: { send() {} } };
    const request = {
      query: "职场成长",
      hashtags: [],
      filters: {
        platforms: ["douyin"],
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 3,
      },
    };
    const active = handlers.get(SEARCH_CHANNELS.start)?.(event, request) as { jobId: string };
    await startedSearching;

    const firstShutdown = lifecycle.shutdown();
    const secondShutdown = lifecycle.shutdown();
    await Promise.all([firstShutdown, secondShutdown]);

    expect(database.prepare("SELECT status FROM search_jobs WHERE id = ?").get(active.jobId))
      .toEqual({ status: "cancelled" });
    expect(handlers.get(SEARCH_CHANNELS.start)?.(event, request)).toEqual({ status: "shutting-down" });
    expect(database.prepare("SELECT COUNT(*) AS count FROM search_jobs").get()).toEqual({ count: 1 });
  });
});
