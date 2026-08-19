import { describe, expect, it, vi } from "vitest";

import { EXPORT_CHANNELS, registerExportIpc } from "./export-ipc";

const request = {
  scope: "selected-only" as const,
  searchJobId: "00000000-0000-4000-8000-000000000001",
  selectedVideoKeys: ["douyin:video-001"],
};
const saveRequest = {
  ...request,
  snapshotToken: "00000000-0000-4000-8000-000000000010",
};

function harness(trusted = true) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const service = {
    preview: vi.fn(async () => ({ scope: request.scope, counts: { results: 1, analyses: 0, trendingTopics: 0, trendingVideos: 0 }, sheets: ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"] as ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"], canSave: true, snapshotToken: saveRequest.snapshotToken })),
    save: vi.fn(async () => ({ status: "saved" as const, path: "C:\\Exports\\result.xlsx", recordCount: 1 })),
    listHistory: vi.fn(() => []),
    beginSnapshotShutdown: vi.fn(),
    clearSnapshots: vi.fn(),
  };
  const lifecycle = registerExportIpc({
    ipcMain: { handle: (channel, handler) => { handlers.set(channel, handler as (...args: unknown[]) => unknown); } },
    service,
    isTrustedSender: () => trusted,
  });
  const event = { sender: {} };
  return { service, lifecycle, invoke: (channel: string, ...values: unknown[]) => handlers.get(channel)!(event, ...values) };
}

describe("registerExportIpc", () => {
  it("exposes preview, save, and payload-free history through strict typed requests", async () => {
    const { invoke, service } = harness();

    await expect(invoke(EXPORT_CHANNELS.preview, request)).resolves.toMatchObject({ canSave: true });
    await expect(invoke(EXPORT_CHANNELS.save, saveRequest)).resolves.toEqual({ status: "saved", path: "C:\\Exports\\result.xlsx", recordCount: 1 });
    expect(invoke(EXPORT_CHANNELS.history)).toEqual([]);
    expect(service.preview).toHaveBeenCalledWith(request);
    expect(service.save).toHaveBeenCalledWith(saveRequest);
  });

  it("checks sender trust before parsing and rejects unknown, duplicate, or inconsistent fields", () => {
    const untrusted = harness(false);
    expect(() => untrusted.invoke(EXPORT_CHANNELS.preview, { scope: "bad" })).toThrow("Unauthorized IPC sender");
    expect(untrusted.service.preview).not.toHaveBeenCalled();

    const { invoke } = harness();
    expect(() => invoke(EXPORT_CHANNELS.preview, { ...request, extra: true })).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.preview, { ...request, selectedVideoKeys: ["douyin:video-001", "douyin:video-001"] })).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.preview, { ...request, selectedVideoKeys: ["unsafe"] })).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.preview, { scope: "current-filter", selectedVideoKeys: ["douyin:video-001"] })).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.save, request)).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.save, { ...saveRequest, snapshotToken: "not-a-token" })).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.save, { ...saveRequest, path: "C:\\forged.xlsx" })).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.save, { ...saveRequest, results: [{ id: "forged" }] })).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.history, undefined)).toThrow();
  });

  it("requires exactly one payload for preview and save", () => {
    const { invoke } = harness();
    expect(() => invoke(EXPORT_CHANNELS.preview)).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.preview, request, request)).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.save)).toThrow();
    expect(() => invoke(EXPORT_CHANNELS.save, request, request)).toThrow();
  });

  it("drains an active save and rejects new work after shutdown", async () => {
    const { service, lifecycle, invoke } = harness();
    let resolveSave!: () => void;
    service.save.mockImplementation(() => new Promise((resolve) => { resolveSave = () => resolve({ status: "saved", path: "C:\\result.xlsx", recordCount: 1 }); }));
    const saving = invoke(EXPORT_CHANNELS.save, saveRequest);
    const shuttingDown = lifecycle.shutdown();
    await Promise.resolve();
    await expect(invoke(EXPORT_CHANNELS.preview, request)).rejects.toThrow("shutting down");
    resolveSave();
    await expect(saving).resolves.toMatchObject({ status: "saved" });
    await expect(shuttingDown).resolves.toBeUndefined();
    expect(service.clearSnapshots).toHaveBeenCalledOnce();
  });

  it("blocks snapshot commits before draining a late preview and clears again after it settles", async () => {
    const { service, lifecycle, invoke } = harness();
    let resolvePreview!: () => void;
    service.preview.mockImplementation(() => new Promise((resolve) => {
      resolvePreview = () => resolve({
        scope: request.scope, counts: { results: 1, analyses: 0, trendingTopics: 0, trendingVideos: 0 },
        sheets: ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"], canSave: true,
        snapshotToken: saveRequest.snapshotToken,
      });
    }));
    const previewing = invoke(EXPORT_CHANNELS.preview, request);

    const shuttingDown = lifecycle.shutdown();
    expect(service.beginSnapshotShutdown).toHaveBeenCalledOnce();
    expect(service.clearSnapshots).not.toHaveBeenCalled();
    resolvePreview();
    await expect(previewing).resolves.toMatchObject({ canSave: true });
    await shuttingDown;

    expect(service.clearSnapshots).toHaveBeenCalledOnce();
    expect(service.beginSnapshotShutdown.mock.invocationCallOrder[0]).toBeLessThan(service.clearSnapshots.mock.invocationCallOrder[0]!);
  });
});
