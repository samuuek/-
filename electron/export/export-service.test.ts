import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { exportFixture } from "../../tests/fixtures/export-records";
import {
  ExportSaveError,
  ExportService,
  generatedExportFilename,
  type ExportHistoryEntry,
  type ExportSelection,
} from "./export-service";
import type { ExportInput } from "./workbook-builder";

const directories: string[] = [];
const selection: ExportSelection = { scope: "current-filter", selectedVideoKeys: [] };

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "radar-export-service-"));
  directories.push(directory);
  return directory;
}

function harness(options: {
  dialogResult?: { canceled: boolean; filePath?: string };
  serializeWorkbook?: (input: ExportInput, destination: string) => Promise<void>;
  rename?: (source: string, destination: string) => Promise<void>;
  loadInput?: (request: ExportSelection, generatedAt: string) => Promise<ExportInput>;
  historyAdd?: (entry: ExportHistoryEntry) => void;
  now?: () => Date;
  createSnapshotToken?: () => string;
  maxSnapshots?: number;
  scheduleSnapshotExpiry?: (callback: () => void, delayMs: number) => { cancel(): void; unref?(): void };
} = {}) {
  const history: ExportHistoryEntry[] = [];
  const historyStore = {
    add: vi.fn((entry: ExportHistoryEntry) => { options.historyAdd?.(entry); history.unshift(entry); }),
    list: vi.fn(() => [...history]),
  };
  const showSaveDialog = vi.fn(async () => options.dialogResult ?? ({ canceled: true }));
  const loadInput = vi.fn(options.loadInput ?? (async (_request: ExportSelection, generatedAt: string) => ({ ...exportFixture, generatedAt })));
  const serviceOptions = {
    showSaveDialog,
    loadInput,
    historyStore,
    now: options.now ?? (() => new Date("2026-08-17T03:04:05.000Z")),
    createId: () => "11111111-1111-4111-8111-111111111111",
    createSnapshotToken: options.createSnapshotToken,
    maxSnapshots: options.maxSnapshots,
    scheduleSnapshotExpiry: options.scheduleSnapshotExpiry,
    ...(options.serializeWorkbook === undefined ? {} : { serializeWorkbook: options.serializeWorkbook }),
    ...(options.rename === undefined ? {} : { rename: options.rename }),
  };
  const service = new ExportService(serviceOptions);
  return { service, showSaveDialog, loadInput, historyStore, history };
}

async function previewedSave(service: ExportService, request = selection) {
  const preview = await service.preview(request);
  return service.save({ ...request, snapshotToken: preview.snapshotToken });
}

describe("ExportService", () => {
  it("returns cancelled without building a workbook or writing history", async () => {
    const { service, showSaveDialog, loadInput, historyStore } = harness();
    const preview = await service.preview(selection);
    loadInput.mockClear();

    await expect(service.save({ ...selection, snapshotToken: preview.snapshotToken })).resolves.toEqual({ status: "cancelled", path: null, recordCount: 0 });

    expect(showSaveDialog).toHaveBeenCalledWith("视频灵感雷达-20260817-030405.xlsx");
    expect(loadInput).not.toHaveBeenCalled();
    expect(historyStore.add).not.toHaveBeenCalled();
  });

  it("writes a reloadable workbook to a unique partial file, atomically renames it, then records history", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "灵感导出.xlsx");
    const { service, historyStore } = harness({ dialogResult: { canceled: false, filePath: destination } });

    await expect(previewedSave(service)).resolves.toEqual({ status: "saved", path: destination, recordCount: 2 });

    await expect(access(destination)).resolves.toBeUndefined();
    expect((await readdir(directory)).filter((name) => name.endsWith(".partial"))).toEqual([]);
    expect(historyStore.add).toHaveBeenCalledWith(expect.objectContaining({
      id: "11111111-1111-4111-8111-111111111111", path: destination, scope: "current-filter",
      counts: { results: 2, analyses: 1, trendingTopics: 1, trendingVideos: 1 }, recordCount: 2,
      generatedAt: "2026-08-17T03:04:05.000Z",
    }));
  });

  it("uses a collision-resistant partial name and preserves an unrelated partial file", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "灵感导出.xlsx");
    const unrelated = `${destination}.partial`;
    await writeFile(unrelated, "unrelated", "utf8");
    const { service } = harness({ dialogResult: { canceled: false, filePath: destination } });

    await previewedSave(service);

    await expect(access(unrelated)).resolves.toBeUndefined();
  });

  it("removes its partial file and does not record history when serialization fails", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "失败.xlsx");
    let partialPath = "";
    const { service, historyStore } = harness({
      dialogResult: { canceled: false, filePath: destination },
      serializeWorkbook: async (_input, partial) => { partialPath = partial; await writeFile(partial, "partial", "utf8"); throw new Error("write failed"); },
    });

    await expect(previewedSave(service)).rejects.toThrow("export-write-failed");

    await expect(access(partialPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(historyStore.add).not.toHaveBeenCalled();
  });

  it("maps access-denied replacement to file-in-use and removes its partial file", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "占用.xlsx");
    let partialPath = "";
    const { service, historyStore } = harness({
      dialogResult: { canceled: false, filePath: destination },
      serializeWorkbook: async (_input, partial) => { partialPath = partial; await writeFile(partial, "partial", "utf8"); },
      rename: async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); },
    });

    await expect(previewedSave(service)).rejects.toMatchObject({ name: "ExportSaveError", code: "file-in-use" } satisfies Partial<ExportSaveError>);
    await expect(access(partialPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(historyStore.add).not.toHaveBeenCalled();
  });

  it("uses a numbered destination when an atomic rename reports a name collision", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "灵感导出.xlsx");
    const rename = vi.fn(async (source: string, target: string) => {
      if (target === destination) throw Object.assign(new Error("exists"), { code: "EEXIST" });
      await import("node:fs/promises").then(({ rename: actualRename }) => actualRename(source, target));
    });
    const { service, historyStore } = harness({ dialogResult: { canceled: false, filePath: destination }, rename });
    const fallback = path.join(directory, "灵感导出 (1).xlsx");

    await expect(previewedSave(service)).resolves.toEqual({ status: "saved", path: fallback, recordCount: 2 });
    await expect(access(fallback)).resolves.toBeUndefined();
    expect(historyStore.add).toHaveBeenCalledWith(expect.objectContaining({ path: fallback }));
  });

  it("generates the exact fallback filename", () => {
    expect(generatedExportFilename(new Date("2026-08-17T03:04:05.000Z"))).toBe("视频灵感雷达-20260817-030405.xlsx");
  });

  it("saves the immutable preview snapshot after repositories change", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "snapshot.xlsx");
    const token = "00000000-0000-4000-8000-000000000010";
    let currentInput: ExportInput = exportFixture;
    let serializedInput: ExportInput | null = null;
    const { service, historyStore, loadInput } = harness({
      dialogResult: { canceled: false, filePath: destination },
      createSnapshotToken: () => token,
      loadInput: async () => currentInput,
      serializeWorkbook: async (input, partial) => { serializedInput = input; await writeFile(partial, "snapshot", "utf8"); },
    });
    const preview = await service.preview(selection);
    currentInput = {
      ...exportFixture,
      results: exportFixture.results.slice(0, 1),
      analyses: [],
      trendingTopics: [],
      trendingVideos: [],
    };
    await expect(service.save({ ...selection, snapshotToken: preview.snapshotToken })).resolves.toMatchObject({ recordCount: 2 });

    expect(preview).toMatchObject({ snapshotToken: token, counts: { results: 2, analyses: 1, trendingTopics: 1, trendingVideos: 1 } });
    expect(serializedInput).toEqual(exportFixture);
    expect(loadInput).toHaveBeenCalledOnce();
    expect(historyStore.add).toHaveBeenCalledWith(expect.objectContaining({
      counts: { results: 2, analyses: 1, trendingTopics: 1, trendingVideos: 1 },
    }));
  });

  it("rejects a token bound to another request, an expired token, and a replay", async () => {
    const directory = await tempDirectory();
    const token = "00000000-0000-4000-8000-000000000011";
    let now = new Date("2026-08-17T03:04:05.000Z");
    const { service } = harness({
      dialogResult: { canceled: false, filePath: path.join(directory, "bound.xlsx") },
      createSnapshotToken: () => token,
      now: () => now,
    });
    const preview = await service.preview(selection);

    await expect(service.save({ scope: "selected-only", selectedVideoKeys: ["douyin:video-1"], snapshotToken: preview.snapshotToken }))
      .rejects.toMatchObject({ code: "snapshot-mismatch" });
    await expect(service.save({ ...selection, searchJobId: "00000000-0000-4000-8000-000000000099", snapshotToken: preview.snapshotToken }))
      .rejects.toMatchObject({ code: "snapshot-mismatch" });
    now = new Date("2026-08-17T03:10:00.001Z");
    await expect(service.save({ ...selection, snapshotToken: preview.snapshotToken }))
      .rejects.toMatchObject({ code: "snapshot-expired" });

    now = new Date("2026-08-17T03:04:05.000Z");
    const replayPreview = await service.preview(selection);
    await expect(service.save({ ...selection, snapshotToken: replayPreview.snapshotToken })).resolves.toMatchObject({ status: "saved" });
    await expect(service.save({ ...selection, snapshotToken: replayPreview.snapshotToken }))
      .rejects.toMatchObject({ code: "snapshot-not-found" });
  });

  it("creates opaque distinct snapshot tokens and clears outstanding snapshots on shutdown", async () => {
    const { service } = harness();
    const first = await service.preview(selection);
    const second = await service.preview(selection);

    expect(first.snapshotToken).toMatch(/^[0-9a-f-]{36}$/i);
    expect(second.snapshotToken).not.toBe(first.snapshotToken);
    service.clearSnapshots();
    await expect(service.save({ ...selection, snapshotToken: second.snapshotToken }))
      .rejects.toMatchObject({ code: "snapshot-not-found" });
  });

  it("automatically releases an abandoned snapshot at its deadline using an unref'd expiry handle", async () => {
    let expire!: () => void;
    const cancel = vi.fn();
    const unref = vi.fn();
    const scheduleSnapshotExpiry = vi.fn((callback: () => void, delayMs: number) => {
      expire = callback;
      return { cancel, unref };
    });
    const { service } = harness({ scheduleSnapshotExpiry });
    const preview = await service.preview(selection);

    expect(scheduleSnapshotExpiry).toHaveBeenCalledWith(expect.any(Function), 300_000);
    expect(unref).toHaveBeenCalledOnce();
    expire();

    await expect(service.save({ ...selection, snapshotToken: preview.snapshotToken }))
      .rejects.toMatchObject({ code: "snapshot-not-found" });
  });

  it("strictly bounds retained snapshots and cancels the oldest expiry handle on eviction", async () => {
    const tokens = [
      "00000000-0000-4000-8000-000000000021",
      "00000000-0000-4000-8000-000000000022",
      "00000000-0000-4000-8000-000000000023",
    ];
    const handles = tokens.map(() => ({ cancel: vi.fn(), unref: vi.fn() }));
    let scheduled = 0;
    const { service } = harness({
      maxSnapshots: 2,
      createSnapshotToken: () => tokens.shift()!,
      scheduleSnapshotExpiry: () => handles[scheduled++]!,
    });
    const first = await service.preview(selection);
    const second = await service.preview(selection);
    const third = await service.preview(selection);

    expect(handles[0]!.cancel).toHaveBeenCalledOnce();
    await expect(service.save({ ...selection, snapshotToken: first.snapshotToken }))
      .rejects.toMatchObject({ code: "snapshot-not-found" });
    await expect(service.save({ ...selection, snapshotToken: second.snapshotToken })).resolves.toMatchObject({ status: "cancelled" });
    await expect(service.save({ ...selection, snapshotToken: third.snapshotToken })).resolves.toMatchObject({ status: "cancelled" });
  });

  it("prevents a late preview from committing after snapshot shutdown begins", async () => {
    let resolveInput!: (input: ExportInput) => void;
    const loadInput = () => new Promise<ExportInput>((resolve) => { resolveInput = resolve; });
    const createSnapshotToken = vi.fn(() => "00000000-0000-4000-8000-000000000030");
    const { service } = harness({ loadInput, createSnapshotToken });
    const pending = service.preview(selection);

    service.beginSnapshotShutdown();
    resolveInput(exportFixture);

    await expect(pending).rejects.toMatchObject({ code: "export-shutting-down" });
    await expect(service.preview(selection)).rejects.toMatchObject({ code: "export-shutting-down" });
    expect(createSnapshotToken).not.toHaveBeenCalled();
  });

  it("reports a saved file with a typed warning when history persistence fails", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "saved-without-history.xlsx");
    const token = "00000000-0000-4000-8000-000000000012";
    const serializeWorkbook = vi.fn(async (_input: ExportInput, partial: string) => { await writeFile(partial, "workbook", "utf8"); });
    const { service, historyStore } = harness({
      dialogResult: { canceled: false, filePath: destination },
      createSnapshotToken: () => token,
      historyAdd: () => { throw new Error("database unavailable"); },
      serializeWorkbook,
    });
    const preview = await service.preview(selection);

    await expect(service.save({ ...selection, snapshotToken: preview.snapshotToken })).resolves.toEqual({
      status: "saved-with-warning",
      path: destination,
      recordCount: 2,
      warning: "history-unavailable",
    });
    await expect(access(destination)).resolves.toBeUndefined();
    expect(serializeWorkbook).toHaveBeenCalledOnce();
    expect(historyStore.add).toHaveBeenCalledOnce();
  });
});
