import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RadarApi } from "../src/types/radar-api";

const exposeInMainWorld = vi.fn();
const invoke = vi.fn();
const on = vi.fn();
const removeListener = vi.fn();

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer: { invoke, on, removeListener },
}));

describe("preload trending bridge", () => {
  beforeEach(async () => {
    vi.resetModules();
    exposeInMainWorld.mockClear();
    invoke.mockClear();
    on.mockClear();
    removeListener.mockClear();
    await import("./preload.js");
  });

  it("exposes only the typed trending invoke channels and a removable progress listener", async () => {
    const api = exposeInMainWorld.mock.calls[0][1];
    const request = { scope: "all", window: "7d", startAt: null, endAt: null, limit: 5 };
    await api.trending.discover(request);
    await api.trending.cancel("00000000-0000-4000-8000-000000000001");
    await api.trending.latest(request);
    const listener = vi.fn();
    const remove = api.trending.onProgress(listener);
    const handler = on.mock.calls[0][1];
    handler({}, { jobId: "job", progress: {}, snapshot: null });
    remove();

    expect(invoke.mock.calls).toEqual([
      ["radar:trending:discover", request],
      ["radar:trending:cancel", "00000000-0000-4000-8000-000000000001"],
      ["radar:trending:latest", request],
    ]);
    expect(on).toHaveBeenCalledWith("radar:trending:progress", handler);
    expect(listener).toHaveBeenCalledWith({ jobId: "job", progress: {}, snapshot: null });
    expect(removeListener).toHaveBeenCalledWith("radar:trending:progress", handler);
  });

  it("exposes the bounded local analysis workflow bridge and removable progress listener", async () => {
    const api = exposeInMainWorld.mock.calls[0][1];
    const taskId = "00000000-0000-4000-8000-000000000001";
    const analysisId = "00000000-0000-4000-8000-000000000002";
    const videoKey = "douyin:work-001";
    await api.analysis.health();
    await api.analysis.models();
    const startRequest = { videoKey, allowLocalAudio: true };
    await api.analysis.start(startRequest);
    await api.analysis.cancel(taskId);
    await api.analysis.retry(analysisId);
    await api.analysis.status();
    await api.analysis.history(videoKey);
    const listener = vi.fn();
    const remove = api.analysis.onProgress(listener);
    const handler = on.mock.calls.at(-1)![1];
    handler({}, { taskId, videoKey, phase: "preparing" });
    remove();

    expect(invoke.mock.calls).toEqual([
      ["radar:analysis:health"],
      ["radar:analysis:models"],
      ["radar:analysis:start", startRequest],
      ["radar:analysis:cancel", taskId],
      ["radar:analysis:retry", analysisId],
      ["radar:analysis:status"],
      ["radar:analysis:history", videoKey],
    ]);
    expect(listener).toHaveBeenCalledWith({ taskId, videoKey, phase: "preparing" });
    expect(removeListener).toHaveBeenCalledWith("radar:analysis:progress", handler);
  });

  it("exposes only the three typed export invoke channels", async () => {
    const api = exposeInMainWorld.mock.calls[0][1];
    const request = { scope: "selected-only", searchJobId: "00000000-0000-4000-8000-000000000001", selectedVideoKeys: ["douyin:work-001"] };
    const saveRequest = { ...request, snapshotToken: "00000000-0000-4000-8000-000000000010" };

    await api.export.preview(request);
    await api.export.save(saveRequest);
    await api.export.listHistory();

    expect(invoke.mock.calls).toEqual([
      ["radar:export:preview", request],
      ["radar:export:save", saveRequest],
      ["radar:export:history"],
    ]);
  });
});
