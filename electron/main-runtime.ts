const APPLICATION_PROTOCOL = "video-inspiration-radar";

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
  return (event: BeforeQuitEvent): Promise<void> => {
    if (completed) return Promise.resolve();
    event.preventDefault();
    if (pending !== null) return pending;
    // Guard synchronous reentry while aborting analysis constructs the real drain.
    pending = Promise.resolve();
    const analysisShutdown = startCleanup(options.shutdownAnalysis);
    const exportShutdown = startCleanup(options.shutdownExport ?? (() => Promise.resolve()));
    pending = (async () => {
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
