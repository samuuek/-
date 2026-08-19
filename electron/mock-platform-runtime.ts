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
