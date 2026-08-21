import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RadarApi } from "../src/types/radar-api";

const exposeInMainWorld = vi.fn();
const invoke = vi.fn();
const on = vi.fn();
const removeListener = vi.fn();
const send = vi.fn();

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer: { invoke, on, removeListener, send },
}));

describe("preload trending bridge", () => {
  beforeEach(async () => {
    vi.resetModules();
    exposeInMainWorld.mockClear();
    invoke.mockClear();
    on.mockClear();
    removeListener.mockClear();
    send.mockClear();
    await import("./preload.js");
  });

  it("exposes only the fixed renderer-ready signal", () => {
    const api = exposeInMainWorld.mock.calls[0][1] as RadarApi;

    api.application?.ready();

    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("radar:renderer:ready");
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

  it("exposes the exact zero-argument cloud account bridge", async () => {
    const snapshot = { status: "signed-out", profile: null, persistence: "encrypted", error: null };
    invoke
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ status: "browser-opened" })
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(snapshot);
    const api = exposeInMainWorld.mock.calls[0][1] as RadarApi;
    const cloudAccount = api.cloudAccount!;

    await cloudAccount.snapshot();
    await cloudAccount.startLogin();
    await cloudAccount.cancelLogin();
    await cloudAccount.refresh();
    await cloudAccount.logout();

    expect(Object.keys(cloudAccount).sort()).toEqual([
      "cancelLogin",
      "logout",
      "onProgress",
      "refresh",
      "snapshot",
      "startLogin",
    ]);
    expect(invoke.mock.calls).toEqual([
      ["radar:cloud-account:snapshot"],
      ["radar:cloud-account:start-login"],
      ["radar:cloud-account:cancel-login"],
      ["radar:cloud-account:refresh"],
      ["radar:cloud-account:logout"],
    ]);
  });

  it("deduplicates cloud progress globally, sanitizes snapshots, and removes the listener", () => {
    const api = exposeInMainWorld.mock.calls[0][1] as RadarApi;
    const listener = vi.fn();
    const firstCleanup = api.cloudAccount!.onProgress(listener);
    const secondCleanup = api.cloudAccount!.onProgress(listener);
    const handler = on.mock.calls.at(-1)![1];
    const unsafe = {
      status: "authenticated",
      profile: {
        id: "user_Account1",
        displayName: "灵感用户",
        maskedEmail: "u***@example.com",
        plan: "free",
        capabilities: ["cloudAccountV1"],
        updatedAt: "2026-08-18T08:00:00.000Z",
        rawClerkObject: { secret: "SECRET" },
      },
      persistence: "encrypted",
      error: null,
      accessToken: "ACCESS_SECRET",
    };

    expect(on).toHaveBeenCalledTimes(1);
    handler({}, unsafe);
    expect(listener).toHaveBeenCalledOnce();
    const received = listener.mock.calls[0][0];
    expect(received).toEqual({
      status: "authenticated",
      profile: {
        id: "user_Account1",
        displayName: "灵感用户",
        maskedEmail: "u***@example.com",
        plan: "free",
        capabilities: ["cloudAccountV1"],
        updatedAt: "2026-08-18T08:00:00.000Z",
      },
      persistence: "encrypted",
      error: null,
    });
    expect(Object.isFrozen(received)).toBe(true);
    expect(Object.isFrozen(received.profile)).toBe(true);
    expect(Object.isFrozen(received.profile.capabilities)).toBe(true);
    expect(JSON.stringify(received)).not.toContain("SECRET");

    firstCleanup();
    secondCleanup();
    expect(removeListener).toHaveBeenCalledOnce();
    expect(removeListener).toHaveBeenCalledWith("radar:cloud-account:progress", handler);
  });
});
