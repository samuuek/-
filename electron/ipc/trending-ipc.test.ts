import { describe, expect, it, vi } from "vitest";

import type { TrendingSnapshot } from "../../src/services/trending-service";
import { TRENDING_CHANNELS, parseTrendingCancelRequest, registerTrendingIpc } from "./trending-ipc";

const request = { scope: "all" as const, window: "7d" as const, startAt: null, endAt: null, limit: 5 as const };
const snapshot = { id: "00000000-0000-4000-8000-000000000001", request, status: "completed", pausedPlatform: null, connectorVersions: {}, algorithmVersion: "trending-ranking-v1", candidateInputs: [], videos: [], topics: [], capturedAt: "2026-08-16T12:00:00.000Z" } as TrendingSnapshot;

function harness(trusted = true) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = { handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler)) };
  const sender = { send: vi.fn(), isDestroyed: vi.fn(() => false) };
  const event = { sender };
  const discover = vi.fn(async (_request: unknown, _signal: AbortSignal, onProgress?: (progress: unknown) => void) => {
    onProgress?.({ platform: "douyin", phase: "discovering", collected: 2 });
    return snapshot;
  });
  const latest = vi.fn(() => snapshot);
  const lifecycle = registerTrendingIpc({ ipcMain: ipcMain as never, service: { discover } as never, repository: { getLatest: latest } as never, isTrustedSender: () => trusted });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  return { discover, latest, sender, lifecycle, invoke };
}

describe("trending IPC", () => {
  it("rejects untrusted senders before parsing or touching services", async () => {
    const { invoke, discover } = harness(false);
    expect(() => invoke(TRENDING_CHANNELS.discover, request)).toThrow("Unauthorized IPC sender");
    expect(discover).not.toHaveBeenCalled();
  });

  it("strictly rejects malformed discovery, latest, and cancel payloads", async () => {
    const { invoke } = harness();
    expect(() => invoke(TRENDING_CHANNELS.discover, { ...request, unexpected: true })).toThrow();
    expect(() => invoke(TRENDING_CHANNELS.latest, { ...request, limit: 6 })).toThrow();
    expect(() => parseTrendingCancelRequest("not-a-job-id")).toThrow();
  });

  it("starts one discovery, reports progress, and emits the persisted terminal snapshot", async () => {
    const { invoke, sender, lifecycle } = harness();
    const started = await invoke(TRENDING_CHANNELS.discover, request) as { status: string; jobId: string };
    expect(started.status).toBe("started");
    await lifecycle.waitForIdle();
    expect(sender.send).toHaveBeenCalledWith(TRENDING_CHANNELS.progress, expect.objectContaining({ jobId: started.jobId, request, snapshot: null }));
    expect(sender.send).toHaveBeenLastCalledWith(TRENDING_CHANNELS.progress, { jobId: started.jobId, request, progress: { platform: null, phase: "completed", collected: 0 }, snapshot });
  });

  it("returns busy, supports matching cancellation, and drains on shutdown", async () => {
    let release!: (value: TrendingSnapshot) => void;
    const pending = new Promise<TrendingSnapshot>((resolve) => { release = resolve; });
    const { invoke, discover, lifecycle } = harness();
    discover.mockImplementation(async (_request, signal) => {
      await pending;
      expect(signal.aborted).toBe(true);
      return { ...snapshot, status: "cancelled" };
    });
    const started = await invoke(TRENDING_CHANNELS.discover, request) as { jobId: string };
    expect(await invoke(TRENDING_CHANNELS.discover, { ...request, scope: "douyin" })).toEqual({ status: "busy", activeJobId: started.jobId, request });
    expect(await invoke(TRENDING_CHANNELS.cancel, "00000000-0000-4000-8000-000000000099")).toEqual({ cancelled: false });
    expect(await invoke(TRENDING_CHANNELS.cancel, started.jobId)).toEqual({ cancelled: true });
    const shutdown = lifecycle.shutdown();
    release(snapshot);
    await shutdown;
    expect(await invoke(TRENDING_CHANNELS.discover, request)).toEqual({ status: "shutting-down" });
  });

  it("freezes the normalized active request including its current-topic search job", async () => {
    let release!: (value: TrendingSnapshot) => void;
    const pending = new Promise<TrendingSnapshot>((resolve) => { release = resolve; });
    const { invoke, discover, lifecycle } = harness();
    discover.mockImplementation(async () => pending);
    const original = {
      scope: "current-topic",
      window: "7d",
      startAt: null,
      endAt: null,
      limit: 5,
      searchJobId: "search-A",
    };
    const started = await invoke(TRENDING_CHANNELS.discover, original) as { jobId: string };
    original.searchJobId = "search-B";

    expect(await invoke(TRENDING_CHANNELS.discover, request)).toEqual({
      status: "busy",
      activeJobId: started.jobId,
      request: { ...original, searchJobId: "search-A" },
    });
    release(snapshot);
    await lifecycle.waitForIdle();
  });

  it("validates and returns the latest matching snapshot", async () => {
    const { invoke, latest } = harness();
    expect(await invoke(TRENDING_CHANNELS.latest, request)).toBe(snapshot);
    expect(latest).toHaveBeenCalledWith(request);
  });
});
