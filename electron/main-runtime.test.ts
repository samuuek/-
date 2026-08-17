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

  it("starts idempotent analysis cancellation before waiting for other before-quit drains", async () => {
    const order: string[] = [];
    let releaseSearch!: () => void;
    const searchSettled = new Promise<void>((resolve) => { releaseSearch = resolve; });
    const shutdown = createApplicationShutdown({
      shutdownSearch: async () => { order.push("search"); await searchSettled; },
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
    expect(order).toEqual(["analysis", "search"]);
    releaseSearch();
    await Promise.all([first, repeated]);

    expect(firstEvent.preventDefault).toHaveBeenCalledOnce();
    expect(repeatedEvent.preventDefault).toHaveBeenCalledOnce();
    expect(order).toEqual(["analysis", "search", "trending", "sessions", "database", "quit"]);

    const recursiveEvent = { preventDefault: vi.fn() };
    await shutdown(recursiveEvent);
    expect(recursiveEvent.preventDefault).not.toHaveBeenCalled();
    expect(order).toEqual(["analysis", "search", "trending", "sessions", "database", "quit"]);
  });

  it("immediately cancels analysis and awaits its settlement when the last Windows window closes", async () => {
    const order: string[] = [];
    let releaseSearch!: () => void;
    let releaseAnalysis!: () => void;
    const searchIdle = new Promise<void>((resolve) => { releaseSearch = resolve; });
    const analysisSettled = new Promise<void>((resolve) => { releaseAnalysis = resolve; });
    const quit = vi.fn();
    const shutdownAnalysis = vi.fn(() => {
      order.push("analysis-shutdown");
      return analysisSettled;
    });
    const handleAllWindowsClosed = createWindowCloseHandler({
      platform: "win32",
      waitForSearchIdle: () => searchIdle,
      waitForTrendingIdle: async () => { order.push("trending-idle"); },
      shutdownAnalysis,
      hasOpenWindows: () => false,
      quit,
    });

    const closing = handleAllWindowsClosed();
    expect(shutdownAnalysis).toHaveBeenCalledOnce();
    expect(order).toEqual(["analysis-shutdown"]);
    expect(quit).not.toHaveBeenCalled();
    releaseSearch();
    await Promise.resolve();
    expect(quit).not.toHaveBeenCalled();
    releaseAnalysis();
    await closing;

    expect(order).toEqual(["analysis-shutdown", "trending-idle"]);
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
    expect(order).toEqual(["analysis", "search", "trending", "sessions", "database", "quit"]);
  });

  it("guards against synchronous before-quit reentry while analysis shutdown starts", async () => {
    const quit = vi.fn();
    const closeDatabase = vi.fn();
    const reentrantEvent = { preventDefault: vi.fn() };
    let reentered = false;
    let shutdown!: ReturnType<typeof createApplicationShutdown>;
    const shutdownAnalysis = vi.fn(async () => {
      if (!reentered) {
        reentered = true;
        await shutdown(reentrantEvent);
      }
    });
    shutdown = createApplicationShutdown({
      shutdownSearch: async () => undefined,
      shutdownTrending: async () => undefined,
      shutdownAnalysis,
      closeSessions: async () => undefined,
      closeDatabase,
      quit,
    });

    await shutdown({ preventDefault: vi.fn() });

    expect(shutdownAnalysis).toHaveBeenCalledOnce();
    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(quit).toHaveBeenCalledOnce();
    expect(reentrantEvent.preventDefault).toHaveBeenCalledOnce();
  });
});
