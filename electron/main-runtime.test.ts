import { describe, expect, it, vi } from "vitest";
import { initializePlatformRuntime } from "./main-runtime";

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
    expect(registerSearchIpc).toHaveBeenCalledWith(searchService);
    expect(runtime).toEqual({ sessionManager, connectors: liveConnectors, searchService });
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
      registerSearchIpc: () => undefined,
    });

    expect(createLiveConnectors).not.toHaveBeenCalled();
    expect(runtime.connectors).toBe(mockConnectors);
    expect(registerAccountIpc).toHaveBeenCalledWith(sessionManager);
  });
});
