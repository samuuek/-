import { describe, expect, it, vi } from "vitest";
import {
  createApplicationShutdown,
  createWindowCloseHandler,
  initializePlatformRuntime,
} from "./main-runtime";

describe("initializePlatformRuntime", () => {
  it("creates one session manager and shares it with account IPC and both live connectors", () => {
    const sessionManager = { kind: "session-manager" };
    const liveConnectors = [{ platform: "douyin" }, { platform: "xiaohongshu" }];
    const searchService = { kind: "search-service" };
    const createSessionManager = vi.fn(() => sessionManager);
    const createLiveConnectors = vi.fn(() => liveConnectors);
    const createMockConnectors = vi.fn(() => [{ platform: "mock" }]);
    const createSearchService = vi.fn(() => searchService);
    const registerAccountIpc = vi.fn();
    const registerSearchIpc = vi.fn();
    const searchRuntime = { shutdown: vi.fn(), waitForIdle: vi.fn() };
    registerSearchIpc.mockReturnValue(searchRuntime);

    const runtime = initializePlatformRuntime({
      useMockConnectors: false,
      createSessionManager,
      createLiveConnectors,
      createMockConnectors,
      createSearchService,
      registerAccountIpc,
      registerSearchIpc,
    });

    expect(createSessionManager).toHaveBeenCalledOnce();
    expect(createLiveConnectors).toHaveBeenCalledWith(sessionManager);
    expect(createMockConnectors).not.toHaveBeenCalled();
    expect(createSearchService).toHaveBeenCalledWith(liveConnectors);
    expect(registerAccountIpc).toHaveBeenCalledWith(sessionManager);
    expect(registerSearchIpc).toHaveBeenCalledWith(searchService, sessionManager);
    expect(runtime).toEqual({ sessionManager, connectors: liveConnectors, searchService, searchRuntime });
  });

  it("keeps mock mode deterministic without constructing live connectors", () => {
    const sessionManager = { kind: "session-manager" };
    const mockConnectors = [{ platform: "douyin-mock" }, { platform: "xiaohongshu-mock" }];
    const createLiveConnectors = vi.fn();
    const registerAccountIpc = vi.fn();

    const runtime = initializePlatformRuntime({
      useMockConnectors: true,
      createSessionManager: () => sessionManager,
      createLiveConnectors,
      createMockConnectors: () => mockConnectors,
      createSearchService: (connectors) => ({ connectors }),
      registerAccountIpc,
      registerSearchIpc: () => ({
        shutdown: async () => undefined,
        waitForIdle: async () => undefined,
      }),
    });

    expect(createLiveConnectors).not.toHaveBeenCalled();
    expect(runtime.connectors).toBe(mockConnectors);
    expect(registerAccountIpc).toHaveBeenCalledWith(sessionManager);
  });

  it("serializes one before-quit drain before database close and permits the final recursive quit", async () => {
    const order: string[] = [];
    const shutdown = createApplicationShutdown({
      shutdownSearch: async () => { order.push("search"); },
      shutdownTrending: async () => { order.push("trending"); },
      shutdownAnalysis: async () => { order.push("analysis"); },
      closeSessions: async () => { order.push("sessions"); },
      closeDatabase: () => { order.push("database"); },
      quit: () => { order.push("quit"); },
    });
    const firstEvent = { preventDefault: vi.fn() };
    const repeatedEvent = { preventDefault: vi.fn() };

    const first = shutdown(firstEvent);
    const repeated = shutdown(repeatedEvent);
    await Promise.all([first, repeated]);

    expect(firstEvent.preventDefault).toHaveBeenCalledOnce();
    expect(repeatedEvent.preventDefault).toHaveBeenCalledOnce();
    expect(order).toEqual(["search", "trending", "analysis", "sessions", "database", "quit"]);

    const recursiveEvent = { preventDefault: vi.fn() };
    await shutdown(recursiveEvent);
    expect(recursiveEvent.preventDefault).not.toHaveBeenCalled();
    expect(order).toEqual(["search", "trending", "analysis", "sessions", "database", "quit"]);
  });

  it("waits for an active search to finish before quitting after the last Windows window closes", async () => {
    const order: string[] = [];
    let releaseSearch!: () => void;
    const searchIdle = new Promise<void>((resolve) => { releaseSearch = resolve; });
    const quit = vi.fn();
    const handleAllWindowsClosed = createWindowCloseHandler({
      platform: "win32",
      waitForSearchIdle: () => searchIdle,
      waitForTrendingIdle: async () => { order.push("trending-idle"); },
      waitForAnalysisIdle: async () => { order.push("analysis-idle"); },
      hasOpenWindows: () => false,
      quit,
    });

    const closing = handleAllWindowsClosed();
    expect(quit).not.toHaveBeenCalled();
    releaseSearch();
    await closing;

    expect(order).toEqual(["trending-idle", "analysis-idle"]);
    expect(quit).toHaveBeenCalledOnce();
  });

  it("continues shutdown after an analysis lifecycle failure", async () => {
    const order: string[] = [];
    const shutdown = createApplicationShutdown({
      shutdownSearch: async () => { order.push("search"); },
      shutdownTrending: async () => { order.push("trending"); },
      shutdownAnalysis: async () => { order.push("analysis"); throw new Error("analysis drain failed"); },
      closeSessions: async () => { order.push("sessions"); },
      closeDatabase: () => { order.push("database"); },
      quit: () => { order.push("quit"); },
    });
    await shutdown({ preventDefault: vi.fn() });
    expect(order).toEqual(["search", "trending", "analysis", "sessions", "database", "quit"]);
  });
});
