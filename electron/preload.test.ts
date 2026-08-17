import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RadarApi } from "../src/types/radar-api";

type AnalysisGenerateResult = Awaited<ReturnType<NonNullable<RadarApi["analysis"]>["generate"]>>;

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

  it("exposes the bounded local analysis invoke bridge", async () => {
    const api = exposeInMainWorld.mock.calls[0][1];
    const request = { taskId: "00000000-0000-4000-8000-000000000001", model: "qwen2.5:3b", prompt: "analyze" };
    await api.analysis.health();
    await api.analysis.models();
    await api.analysis.generate(request);
    await api.analysis.cancel({ taskId: request.taskId });

    expect(invoke.mock.calls).toEqual([
      ["radar:analysis:health"],
      ["radar:analysis:models"],
      ["radar:analysis:generate", request],
      ["radar:analysis:cancel", { taskId: request.taskId }],
    ]);
  });

  it("preserves the public shutting-down generation result", async () => {
    const shuttingDown: AnalysisGenerateResult = { status: "shutting-down" };
    invoke.mockResolvedValueOnce(shuttingDown);
    const api = exposeInMainWorld.mock.calls[0][1] as RadarApi;
    const result = await api.analysis?.generate({
      taskId: "00000000-0000-4000-8000-000000000001",
      model: "qwen2.5:3b",
      prompt: "analyze",
    });

    expect(result).toEqual(shuttingDown);
  });
});
