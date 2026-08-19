import { describe, expect, it, vi } from "vitest";

import { createCloudAccountRuntime } from "./cloud-account-runtime";

const callback = "video-inspiration-radar://oauth/callback?code=authorization-code&state=transaction-state";

function createService() {
  return {
    initialize: vi.fn(async (): Promise<void> => undefined),
    handleCallback: vi.fn(async (_rawUrl: string): Promise<void> => undefined),
    shutdown: vi.fn(async (): Promise<void> => undefined),
  };
}

describe("CloudAccountRuntime", () => {
  it("initializes the owned cloud account service", async () => {
    const service = createService();
    const runtime = createCloudAccountRuntime({ service, focusWindow: vi.fn() });

    await runtime.initialize();

    expect(service.initialize).toHaveBeenCalledOnce();
  });

  it("routes one exact second-instance callback and focuses the existing window", async () => {
    const service = createService();
    const focusWindow = vi.fn();
    const runtime = createCloudAccountRuntime({ service, focusWindow });

    runtime.routeSecondInstance(["video-inspiration-radar.exe", callback]);
    await Promise.resolve();

    expect(service.handleCallback).toHaveBeenCalledOnce();
    expect(service.handleCallback).toHaveBeenCalledWith(callback);
    expect(focusWindow).toHaveBeenCalledOnce();
  });

  it.each([
    [["video-inspiration-radar.exe", "--settings"]],
    [[callback, callback]],
    [[callback, "video-inspiration-radar://oauth/callback?code=other&state=other"]],
  ])("ignores ordinary arguments and ambiguous duplicate callbacks: %j", async (argv) => {
    const service = createService();
    const focusWindow = vi.fn();
    const runtime = createCloudAccountRuntime({ service, focusWindow });

    runtime.routeSecondInstance(argv);
    await Promise.resolve();

    expect(service.handleCallback).not.toHaveBeenCalled();
    expect(focusWindow).toHaveBeenCalledOnce();
  });

  it("ignores callbacks from the moment shutdown starts", async () => {
    const service = createService();
    let releaseShutdown!: () => void;
    service.shutdown.mockImplementation(() => new Promise<void>((resolve) => { releaseShutdown = resolve; }));
    const focusWindow = vi.fn();
    const runtime = createCloudAccountRuntime({ service, focusWindow });

    const shutdown = runtime.shutdown();
    runtime.routeSecondInstance([callback]);

    expect(service.handleCallback).not.toHaveBeenCalled();
    expect(focusWindow).not.toHaveBeenCalled();
    releaseShutdown();
    await shutdown;
  });

  it("consumes callback rejection without delaying focus or service-bounded shutdown", async () => {
    const service = createService();
    service.handleCallback.mockRejectedValue(new Error("secret callback failure"));
    const focusWindow = vi.fn();
    const runtime = createCloudAccountRuntime({ service, focusWindow });

    runtime.routeSecondInstance([callback]);
    expect(focusWindow).toHaveBeenCalledOnce();
    await Promise.resolve();
    await runtime.shutdown();

    expect(service.shutdown).toHaveBeenCalledOnce();
  });

  it("does not wait for a callback operation before starting bounded service shutdown", async () => {
    const service = createService();
    service.handleCallback.mockImplementation(() => new Promise<undefined>(() => undefined));
    const runtime = createCloudAccountRuntime({ service, focusWindow: vi.fn() });

    runtime.routeSecondInstance([callback]);
    await runtime.shutdown();

    expect(service.shutdown).toHaveBeenCalledOnce();
  });
});
