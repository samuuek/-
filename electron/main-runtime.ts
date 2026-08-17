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
  closeSessions(): Promise<void>;
  closeDatabase(): void;
  quit(): void;
}

export interface BeforeQuitEvent {
  preventDefault(): void;
}

export function createApplicationShutdown(options: ApplicationShutdownOptions) {
  let pending: Promise<void> | null = null;
  let completed = false;
  return (event: BeforeQuitEvent): Promise<void> => {
    if (completed) return Promise.resolve();
    event.preventDefault();
    if (pending !== null) return pending;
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
      try {
        await options.shutdownAnalysis();
      } catch {
        // Continue closing owned resources after a bounded analysis cleanup failure.
      }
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
  waitForAnalysisIdle(): Promise<void>;
  hasOpenWindows(): boolean;
  quit(): void;
}

export function createWindowCloseHandler(options: WindowCloseHandlerOptions) {
  return async (): Promise<void> => {
    if (options.platform === "darwin") return;
    await options.waitForSearchIdle();
    await options.waitForTrendingIdle();
    await options.waitForAnalysisIdle();
    if (!options.hasOpenWindows()) options.quit();
  };
}
