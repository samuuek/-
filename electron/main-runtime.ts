import type { CloudAccountSnapshot } from "./cloud/cloud-account-service";

const APPLICATION_PROTOCOL = "video-inspiration-radar";

export interface CloudAccountApplicationService {
  initialize(): Promise<CloudAccountSnapshot>;
  snapshot(): CloudAccountSnapshot;
  startLogin(): Promise<{ status: "browser-opened" | "busy" | "unavailable" }>;
  handleCallback(rawUrl: string): Promise<CloudAccountSnapshot>;
  cancelLogin(): Promise<CloudAccountSnapshot>;
  refresh(): Promise<CloudAccountSnapshot>;
  logout(): Promise<CloudAccountSnapshot>;
  subscribe(listener: (snapshot: CloudAccountSnapshot) => void): () => void;
  shutdown(): Promise<void>;
}

interface CloudAccountApplicationRuntime {
  initialize(): Promise<void>;
  routeSecondInstance(argv: readonly string[]): void;
  shutdown(): Promise<void>;
}

export interface ApplicationStartupLifecycle {
  run<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T | null>;
  shutdown(): Promise<void>;
}

interface ApplicationStartupLifecycleOptions {
  joinTimeoutMs?: number;
}

const DEFAULT_STARTUP_JOIN_TIMEOUT_MS = 2_000;

export function createApplicationStartupLifecycle(
  options: ApplicationStartupLifecycleOptions = {},
): ApplicationStartupLifecycle {
  const joinTimeoutMs = options.joinTimeoutMs ?? DEFAULT_STARTUP_JOIN_TIMEOUT_MS;
  if (!Number.isFinite(joinTimeoutMs) || joinTimeoutMs < 0) {
    throw new Error("Application startup join deadline is invalid");
  }
  const controller = new AbortController();
  let stopping = false;
  let active: Promise<unknown> | null = null;

  return {
    async run<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
      if (stopping) return null;
      const current = operation(controller.signal);
      active = current;
      try {
        return await current;
      } finally {
        if (active === current) active = null;
      }
    },

    async shutdown(): Promise<void> {
      if (!stopping) {
        stopping = true;
        controller.abort();
      }
      const current = active;
      if (current === null) return;
      const settlement = current.then(() => undefined, () => undefined);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, joinTimeoutMs);
      });
      await Promise.race([settlement, deadline]);
      if (timeout !== undefined) clearTimeout(timeout);
    },
  };
}

interface CloudAccountApplicationOptions<TCloudRuntime extends CloudAccountApplicationRuntime> {
  lifecycle?: ApplicationStartupLifecycle;
  whenReady(): Promise<unknown>;
  createService(): CloudAccountApplicationService;
  createRuntime(service: CloudAccountApplicationService): TCloudRuntime;
  registerIpc(service: CloudAccountApplicationService): () => void;
  initializeLocalRuntime(signal: AbortSignal): Promise<void>;
  createWindow(): void;
}

const CLOUD_UNAVAILABLE_ERROR = "Cloud service is unavailable";

function unavailableSnapshot(persistence: CloudAccountSnapshot["persistence"]): CloudAccountSnapshot {
  return Object.freeze({
    status: "unavailable",
    profile: null,
    persistence,
    error: CLOUD_UNAVAILABLE_ERROR,
  });
}

function createUnavailableService(): CloudAccountApplicationService {
  const snapshot = unavailableSnapshot("memory-only");
  return {
    initialize: async () => snapshot,
    snapshot: () => snapshot,
    startLogin: async () => ({ status: "unavailable" }),
    handleCallback: async () => snapshot,
    cancelLogin: async () => snapshot,
    refresh: async () => snapshot,
    logout: async () => snapshot,
    subscribe: () => () => undefined,
    shutdown: async () => undefined,
  };
}

function createFailClosedService(createService: () => CloudAccountApplicationService): CloudAccountApplicationService {
  let service: CloudAccountApplicationService;
  try {
    service = createService();
  } catch {
    return createUnavailableService();
  }
  let initializationFailed = false;
  let failedSnapshot: CloudAccountSnapshot | null = null;
  const fallback = (): CloudAccountSnapshot => {
    if (failedSnapshot !== null) return failedSnapshot;
    let persistence: CloudAccountSnapshot["persistence"] = "memory-only";
    try { persistence = service.snapshot().persistence; } catch { /* Use the fail-closed default. */ }
    failedSnapshot = unavailableSnapshot(persistence);
    return failedSnapshot;
  };
  const current = (): CloudAccountSnapshot => initializationFailed ? fallback() : service.snapshot();
  return {
    async initialize() {
      try {
        return await service.initialize();
      } catch {
        initializationFailed = true;
        return fallback();
      }
    },
    snapshot: current,
    startLogin: () => initializationFailed
      ? Promise.resolve({ status: "unavailable" })
      : service.startLogin(),
    handleCallback: (rawUrl) => initializationFailed
      ? Promise.resolve(fallback())
      : service.handleCallback(rawUrl),
    cancelLogin: () => initializationFailed ? Promise.resolve(fallback()) : service.cancelLogin(),
    refresh: () => initializationFailed ? Promise.resolve(fallback()) : service.refresh(),
    logout: () => initializationFailed ? Promise.resolve(fallback()) : service.logout(),
    subscribe: (listener) => initializationFailed
      ? () => undefined
      : service.subscribe((snapshot) => {
          if (!initializationFailed) listener(snapshot);
        }),
    shutdown: () => service.shutdown(),
  };
}

export async function initializeCloudAccountApplication<TCloudRuntime extends CloudAccountApplicationRuntime>(
  options: CloudAccountApplicationOptions<TCloudRuntime>,
): Promise<{
  service: CloudAccountApplicationService;
  runtime: TCloudRuntime;
  stopCloudIpc(): void;
} | null> {
  const lifecycle = options.lifecycle ?? createApplicationStartupLifecycle();
  return lifecycle.run(async (signal) => {
    await options.whenReady();
    if (signal.aborted) return null;
    const service = createFailClosedService(options.createService);
    const runtime = options.createRuntime(service);
    const stopCloudIpc = options.registerIpc(service);
    await runtime.initialize();
    if (signal.aborted) return null;
    await options.initializeLocalRuntime(signal);
    if (signal.aborted) return null;
    options.createWindow();
    return { service, runtime, stopCloudIpc };
  });
}

interface SingleInstanceApplication {
  readonly isPackaged: boolean;
  requestSingleInstanceLock(): boolean;
  setAsDefaultProtocolClient(protocol: string): boolean;
  on(event: "second-instance", listener: (event: unknown, argv: string[]) => void): unknown;
  quit(): void;
}

interface SingleInstanceApplicationOptions {
  app: SingleInstanceApplication;
  routeSecondInstance(argv: readonly string[]): void;
  startPrimaryInstance(): void;
}

export function startSingleInstanceApplication(options: SingleInstanceApplicationOptions): boolean {
  if (!options.app.requestSingleInstanceLock()) {
    options.app.quit();
    return false;
  }

  if (options.app.isPackaged) {
    try {
      options.app.setAsDefaultProtocolClient(APPLICATION_PROTOCOL);
    } catch {
      // Protocol registration failure must not disable the local application.
    }
  }
  options.app.on("second-instance", (_event, argv) => {
    try {
      options.routeSecondInstance(argv);
    } catch {
      // Malformed external launches must not interrupt the primary instance.
    }
  });
  options.startPrimaryInstance();
  return true;
}

export interface PlatformRuntimeOptions<TSessionManager, TConnector, TSearchService> {
  useMockConnectors: boolean;
  createSessionManager(): TSessionManager;
  createLiveConnectors(sessionManager: TSessionManager): TConnector[];
  createMockConnectors(): TConnector[];
  createSearchService(connectors: TConnector[]): TSearchService;
  registerAccountIpc(sessionManager: TSessionManager): void;
  registerSearchIpc(
    searchService: TSearchService,
    sessionManager: TSessionManager,
  ): { shutdown(): Promise<void>; waitForIdle(): Promise<void> };
}

export function initializePlatformRuntime<TSessionManager, TConnector, TSearchService>(
  options: PlatformRuntimeOptions<TSessionManager, TConnector, TSearchService>,
) {
  const sessionManager = options.createSessionManager();
  const connectors = options.useMockConnectors
    ? options.createMockConnectors()
    : options.createLiveConnectors(sessionManager);
  const searchService = options.createSearchService(connectors);
  options.registerAccountIpc(sessionManager);
  const searchRuntime = options.registerSearchIpc(searchService, sessionManager);
  return { sessionManager, connectors, searchService, searchRuntime };
}

export interface ApplicationShutdownOptions {
  shutdownStartup?(): Promise<void>;
  stopCloudIpc(): void;
  shutdownCloud(): Promise<void>;
  shutdownSearch(): Promise<void>;
  shutdownTrending(): Promise<void>;
  shutdownAnalysis(): Promise<void>;
  shutdownExport?(): Promise<void>;
  closeSessions(): Promise<void>;
  closeDatabase(): void;
  quit(): void;
}

export interface BeforeQuitEvent {
  preventDefault(): void;
}

function startCleanup(operation: () => Promise<void>): Promise<void> {
  try {
    return operation().then(() => undefined, () => undefined);
  } catch {
    return Promise.resolve();
  }
}

export function createApplicationShutdown(options: ApplicationShutdownOptions) {
  let pending: Promise<void> | null = null;
  let completed = false;
  let startingCleanup = false;
  const beginCleanup = (operation: () => Promise<void>): Promise<void> => {
    startingCleanup = true;
    try { return startCleanup(operation); }
    finally { startingCleanup = false; }
  };
  return (event: BeforeQuitEvent): Promise<void> => {
    if (completed) return Promise.resolve();
    event.preventDefault();
    if (startingCleanup) return Promise.resolve();
    if (pending !== null) return pending;
    // Guard synchronous reentry while stopping new cloud work constructs the real drain.
    pending = Promise.resolve();
    pending = (async () => {
      const startupShutdown = beginCleanup(options.shutdownStartup ?? (() => Promise.resolve()));
      try {
        options.stopCloudIpc();
      } catch {
        // Continue with the bounded cloud drain even if IPC teardown is already partial.
      }
      await beginCleanup(options.shutdownCloud);
      await startupShutdown;
      const analysisShutdown = beginCleanup(options.shutdownAnalysis);
      const exportShutdown = beginCleanup(options.shutdownExport ?? (() => Promise.resolve()));
      try {
        await options.shutdownSearch();
      } catch {
        // Continue closing owned resources after a bounded search cleanup failure.
      }
      try {
        await options.shutdownTrending();
      } catch {
        // Continue closing owned resources after a bounded trending cleanup failure.
      }
      await analysisShutdown;
      await exportShutdown;
      try {
        await options.closeSessions();
      } catch {
        // Database close and final quit must still run.
      }
      try {
        options.closeDatabase();
      } finally {
        completed = true;
        options.quit();
      }
    })();
    return pending;
  };
}

export interface WindowCloseHandlerOptions {
  platform: NodeJS.Platform;
  waitForSearchIdle(): Promise<void>;
  waitForTrendingIdle(): Promise<void>;
  shutdownAnalysis(): Promise<void>;
  waitForExportIdle?(): Promise<void>;
  hasOpenWindows(): boolean;
  quit(): void;
}

export function createWindowCloseHandler(options: WindowCloseHandlerOptions) {
  return async (): Promise<void> => {
    if (options.platform === "darwin") return;
    const analysisShutdown = startCleanup(options.shutdownAnalysis);
    const exportIdle = startCleanup(options.waitForExportIdle ?? (() => Promise.resolve()));
    await options.waitForSearchIdle();
    await options.waitForTrendingIdle();
    await analysisShutdown;
    await exportIdle;
    if (!options.hasOpenWindows()) options.quit();
  };
}
