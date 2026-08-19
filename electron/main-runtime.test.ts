import { describe, expect, it, vi } from "vitest";
import {
  createApplicationShutdown,
  createApplicationStartupLifecycle,
  createWindowCloseHandler,
  initializeCloudAccountApplication,
  startSingleInstanceApplication,
} from "./main-runtime";
import { initializePlatformRuntime } from "./mock-platform-runtime";
import type { CloudAccountSnapshot } from "./cloud/cloud-account-service";

function signedOutSnapshot(): CloudAccountSnapshot {
  return { status: "signed-out", profile: null, persistence: "encrypted", error: null };
}

function createCloudService(initialize = vi.fn(async () => signedOutSnapshot())) {
  return {
    initialize,
    snapshot: vi.fn(signedOutSnapshot),
    startLogin: vi.fn(async () => ({ status: "browser-opened" as const })),
    handleCallback: vi.fn(async () => signedOutSnapshot()),
    cancelLogin: vi.fn(async () => signedOutSnapshot()),
    refresh: vi.fn(async () => signedOutSnapshot()),
    logout: vi.fn(async () => signedOutSnapshot()),
    subscribe: vi.fn((_listener: (snapshot: CloudAccountSnapshot) => void) => () => undefined),
    shutdown: vi.fn(async () => undefined),
  };
}

describe("startSingleInstanceApplication", () => {
  it("acquires the single-instance lock before opening the database and registering IPC", () => {
    const order: string[] = [];
    const app = {
      isPackaged: false,
      requestSingleInstanceLock: vi.fn(() => { order.push("lock"); return true; }),
      setAsDefaultProtocolClient: vi.fn(() => true),
      on: vi.fn(),
      quit: vi.fn(),
    };

    const started = startSingleInstanceApplication({
      app,
      routeSecondInstance: vi.fn(),
      startPrimaryInstance: () => {
        order.push("database");
        order.push("ipc");
      },
    });

    expect(started).toBe(true);
    expect(order).toEqual(["lock", "database", "ipc"]);
  });

  it("quits a secondary launch without opening the database or registering IPC", () => {
    const openDatabase = vi.fn();
    const registerIpc = vi.fn();
    const app = {
      isPackaged: true,
      requestSingleInstanceLock: vi.fn(() => false),
      setAsDefaultProtocolClient: vi.fn(() => true),
      on: vi.fn(),
      quit: vi.fn(),
    };

    const started = startSingleInstanceApplication({
      app,
      routeSecondInstance: vi.fn(),
      startPrimaryInstance: () => {
        openDatabase();
        registerIpc();
      },
    });

    expect(started).toBe(false);
    expect(app.quit).toHaveBeenCalledOnce();
    expect(openDatabase).not.toHaveBeenCalled();
    expect(registerIpc).not.toHaveBeenCalled();
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    expect(app.on).not.toHaveBeenCalled();
  });

  it("registers the fixed protocol client only for a packaged primary instance", () => {
    const app = {
      isPackaged: true,
      requestSingleInstanceLock: vi.fn(() => true),
      setAsDefaultProtocolClient: vi.fn(() => true),
      on: vi.fn(),
      quit: vi.fn(),
    };

    startSingleInstanceApplication({
      app,
      routeSecondInstance: vi.fn(),
      startPrimaryInstance: vi.fn(),
    });

    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledOnce();
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith("video-inspiration-radar");
  });

  it("forwards each second-instance argument vector to the pure callback runtime", () => {
    const routeSecondInstance = vi.fn();
    let secondInstanceListener!: (event: unknown, argv: string[]) => void;
    const app = {
      isPackaged: false,
      requestSingleInstanceLock: vi.fn(() => true),
      setAsDefaultProtocolClient: vi.fn(() => true),
      on: vi.fn((event: string, listener: (event: unknown, argv: string[]) => void) => {
        expect(event).toBe("second-instance");
        secondInstanceListener = listener;
      }),
      quit: vi.fn(),
    };

    startSingleInstanceApplication({ app, routeSecondInstance, startPrimaryInstance: vi.fn() });
    secondInstanceListener({}, ["video-inspiration-radar.exe", "--settings"]);

    expect(routeSecondInstance).toHaveBeenCalledOnce();
    expect(routeSecondInstance).toHaveBeenCalledWith(["video-inspiration-radar.exe", "--settings"]);
  });
});

describe("initializeCloudAccountApplication", () => {
  it("cancels startup before readiness and never starts local runtime or a window after shutdown", async () => {
    let releaseReady!: () => void;
    const ready = new Promise<void>((resolve) => { releaseReady = resolve; });
    const lifecycle = createApplicationStartupLifecycle();
    const createService = vi.fn(() => createCloudService());
    const initializeLocalRuntime = vi.fn(async () => undefined);
    const createWindow = vi.fn();
    const startup = initializeCloudAccountApplication({
      lifecycle,
      whenReady: () => ready,
      createService,
      createRuntime: (service) => ({
        initialize: () => service.initialize().then(() => undefined),
        routeSecondInstance: vi.fn(),
        shutdown: () => service.shutdown(),
      }),
      registerIpc: () => () => undefined,
      initializeLocalRuntime,
      createWindow,
    });
    const shutdown = createApplicationShutdown({
      shutdownStartup: () => lifecycle.shutdown(),
      stopCloudIpc: vi.fn(),
      shutdownCloud: async () => undefined,
      shutdownSearch: async () => undefined,
      shutdownTrending: async () => undefined,
      shutdownAnalysis: async () => undefined,
      closeSessions: async () => undefined,
      closeDatabase: vi.fn(),
      quit: vi.fn(),
    })({ preventDefault: vi.fn() });

    releaseReady();
    await Promise.all([startup, shutdown]);

    expect(createService).not.toHaveBeenCalled();
    expect(initializeLocalRuntime).not.toHaveBeenCalled();
    expect(createWindow).not.toHaveBeenCalled();
  });

  it("aborts and joins in-progress local startup before local drains and skips the window", async () => {
    const order: string[] = [];
    let localSignal!: AbortSignal;
    let releaseLocal!: () => void;
    const localPending = new Promise<void>((resolve) => { releaseLocal = resolve; });
    const lifecycle = createApplicationStartupLifecycle();
    const startup = initializeCloudAccountApplication({
      lifecycle,
      whenReady: async () => undefined,
      createService: () => createCloudService(),
      createRuntime: (service) => ({
        initialize: () => service.initialize().then(() => undefined),
        routeSecondInstance: vi.fn(),
        shutdown: () => service.shutdown(),
      }),
      registerIpc: () => () => undefined,
      initializeLocalRuntime: async (signal) => {
        localSignal = signal;
        order.push("local-start");
        await localPending;
        order.push("local-finish");
      },
      createWindow: () => { order.push("window"); },
    });
    await vi.waitFor(() => expect(order).toEqual(["local-start"]));

    const shutdown = createApplicationShutdown({
      shutdownStartup: () => lifecycle.shutdown(),
      stopCloudIpc: () => { order.push("cloud-ipc-stop"); },
      shutdownCloud: async () => { order.push("cloud-shutdown"); },
      shutdownSearch: async () => { order.push("search"); },
      shutdownTrending: async () => { order.push("trending"); },
      shutdownAnalysis: async () => { order.push("analysis"); },
      closeSessions: async () => { order.push("sessions"); },
      closeDatabase: () => { order.push("database"); },
      quit: () => { order.push("quit"); },
    })({ preventDefault: vi.fn() });

    expect(localSignal.aborted).toBe(true);
    expect(order).toEqual(["local-start", "cloud-ipc-stop", "cloud-shutdown"]);
    releaseLocal();
    await Promise.all([startup, shutdown]);

    expect(order).toEqual([
      "local-start", "cloud-ipc-stop", "cloud-shutdown", "local-finish",
      "analysis", "search", "trending", "sessions", "database", "quit",
    ]);
    expect(order).not.toContain("window");
  });

  it("bounds startup join while keeping the late window gate closed", async () => {
    vi.useFakeTimers();
    try {
      let markLocalStarted!: () => void;
      const localStarted = new Promise<void>((resolve) => { markLocalStarted = resolve; });
      let releaseLocal!: () => void;
      const localPending = new Promise<void>((resolve) => { releaseLocal = resolve; });
      const lifecycle = createApplicationStartupLifecycle({ joinTimeoutMs: 25 });
      const createWindow = vi.fn();
      const startup = initializeCloudAccountApplication({
        lifecycle,
        whenReady: async () => undefined,
        createService: () => createCloudService(),
        createRuntime: (service) => ({
          initialize: () => service.initialize().then(() => undefined),
          routeSecondInstance: vi.fn(),
          shutdown: () => service.shutdown(),
        }),
        registerIpc: () => () => undefined,
        initializeLocalRuntime: async () => {
          markLocalStarted();
          await localPending;
        },
        createWindow,
      });
      await localStarted;
      const closeDatabase = vi.fn();
      const quit = vi.fn();
      const shutdown = createApplicationShutdown({
        shutdownStartup: () => lifecycle.shutdown(),
        stopCloudIpc: vi.fn(),
        shutdownCloud: async () => undefined,
        shutdownSearch: async () => undefined,
        shutdownTrending: async () => undefined,
        shutdownAnalysis: async () => undefined,
        closeSessions: async () => undefined,
        closeDatabase,
        quit,
      })({ preventDefault: vi.fn() });

      await vi.advanceTimersByTimeAsync(25);
      await shutdown;
      expect(closeDatabase).toHaveBeenCalledOnce();
      expect(quit).toHaveBeenCalledOnce();
      expect(createWindow).not.toHaveBeenCalled();

      releaseLocal();
      await startup;
      expect(createWindow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shares one fail-closed service with protocol routing and IPC and initializes before local runtime and window", async () => {
    const order: string[] = [];
    const ownedService = createCloudService(vi.fn(async () => {
      order.push("cloud-initialize");
      return signedOutSnapshot();
    }));
    let routedService: unknown;
    let ipcService: unknown;

    const application = await initializeCloudAccountApplication({
      whenReady: async () => { order.push("ready"); },
      createService: () => ownedService,
      createRuntime: (service) => {
        routedService = service;
        return {
          initialize: () => service.initialize().then(() => undefined),
          routeSecondInstance: vi.fn(),
          shutdown: () => service.shutdown(),
        };
      },
      registerIpc: (service) => {
        ipcService = service;
        order.push("cloud-ipc");
        return vi.fn();
      },
      initializeLocalRuntime: async () => { order.push("local-runtime"); },
      createWindow: () => { order.push("window"); },
    });

    expect(application).not.toBeNull();
    if (application === null) throw new Error("startup unexpectedly cancelled");
    expect(routedService).toBe(application.service);
    expect(ipcService).toBe(application.service);
    expect(application.service).not.toBe(ownedService);
    expect(order).toEqual(["ready", "cloud-ipc", "cloud-initialize", "local-runtime", "window"]);
  });

  it("fails closed to a sanitized unavailable snapshot and still creates the local window", async () => {
    const order: string[] = [];
    const rendererProgress = vi.fn();
    let upstreamProgress!: (snapshot: CloudAccountSnapshot) => void;
    const ownedService = createCloudService(vi.fn(async () => {
      throw new Error("secret upstream stack and token");
    }));
    ownedService.subscribe.mockImplementation((listener) => {
      upstreamProgress = listener;
      return () => undefined;
    });

    const application = await initializeCloudAccountApplication({
      whenReady: async () => undefined,
      createService: () => ownedService,
      createRuntime: (service) => ({
        initialize: () => service.initialize().then(() => undefined),
        routeSecondInstance: vi.fn(),
        shutdown: () => service.shutdown(),
      }),
      registerIpc: (service) => service.subscribe(rendererProgress),
      initializeLocalRuntime: async () => { order.push("local-runtime"); },
      createWindow: () => { order.push("window"); },
    });

    expect(application).not.toBeNull();
    if (application === null) throw new Error("startup unexpectedly cancelled");
    expect(application.service.snapshot()).toEqual({
      status: "unavailable",
      profile: null,
      persistence: "encrypted",
      error: "Cloud service is unavailable",
    });
    expect(JSON.stringify(application.service.snapshot())).not.toMatch(/secret|stack|token/i);
    upstreamProgress({
      status: "authenticated",
      profile: {
        id: "user_late",
        displayName: "Late account",
        maskedEmail: "l***@example.com",
        plan: "free",
        capabilities: ["cloudAccountV1"],
        updatedAt: "2026-08-18T00:00:00.000Z",
      },
      persistence: "encrypted",
      error: null,
    });
    expect(rendererProgress).not.toHaveBeenCalled();
    expect(order).toEqual(["local-runtime", "window"]);
  });

  it("fails closed when strict production service construction rejects its config", async () => {
    const createWindow = vi.fn();
    const application = await initializeCloudAccountApplication({
      whenReady: async () => undefined,
      createService: () => { throw new Error("invalid config with secret detail"); },
      createRuntime: (service) => ({
        initialize: () => service.initialize().then(() => undefined),
        routeSecondInstance: vi.fn(),
        shutdown: () => service.shutdown(),
      }),
      registerIpc: () => () => undefined,
      initializeLocalRuntime: async () => undefined,
      createWindow,
    });

    expect(application).not.toBeNull();
    if (application === null) throw new Error("startup unexpectedly cancelled");
    expect(application.service.snapshot()).toEqual({
      status: "unavailable",
      profile: null,
      persistence: "memory-only",
      error: "Cloud service is unavailable",
    });
    expect(createWindow).toHaveBeenCalledOnce();
  });
});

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

  it("stops cloud IPC and drains cloud before starting idempotent local before-quit drains", async () => {
    const order: string[] = [];
    let releaseSearch!: () => void;
    const searchSettled = new Promise<void>((resolve) => { releaseSearch = resolve; });
    const shutdown = createApplicationShutdown({
      stopCloudIpc: () => { order.push("cloud-ipc-stop"); },
      shutdownCloud: async () => { order.push("cloud-shutdown"); },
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
    expect(order).toEqual(["cloud-ipc-stop", "cloud-shutdown"]);
    await vi.waitFor(() => {
      expect(order).toEqual(["cloud-ipc-stop", "cloud-shutdown", "analysis", "search"]);
    });
    releaseSearch();
    await Promise.all([first, repeated]);

    expect(firstEvent.preventDefault).toHaveBeenCalledOnce();
    expect(repeatedEvent.preventDefault).toHaveBeenCalledOnce();
    expect(order).toEqual([
      "cloud-ipc-stop", "cloud-shutdown", "analysis", "search", "trending", "sessions", "database", "quit",
    ]);

    const recursiveEvent = { preventDefault: vi.fn() };
    await shutdown(recursiveEvent);
    expect(recursiveEvent.preventDefault).not.toHaveBeenCalled();
    expect(order).toEqual([
      "cloud-ipc-stop", "cloud-shutdown", "analysis", "search", "trending", "sessions", "database", "quit",
    ]);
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
      stopCloudIpc: vi.fn(),
      shutdownCloud: async () => undefined,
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
      stopCloudIpc: vi.fn(),
      shutdownCloud: async () => undefined,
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
