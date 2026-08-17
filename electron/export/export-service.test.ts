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
  serializeWorkbook?: (destination: string) => Promise<void>;
  rename?: (source: string, destination: string) => Promise<void>;
} = {}) {
  const history: ExportHistoryEntry[] = [];
  const historyStore = {
    add: vi.fn((entry: ExportHistoryEntry) => { history.unshift(entry); }),
    list: vi.fn(() => [...history]),
  };
  const showSaveDialog = vi.fn(async () => options.dialogResult ?? ({ canceled: true }));
  const loadInput = vi.fn(async (_request: ExportSelection, generatedAt: string) => ({ ...exportFixture, generatedAt }));
  const service = new ExportService({
    showSaveDialog,
    loadInput,
    historyStore,
    now: () => new Date("2026-08-17T03:04:05.000Z"),
    createId: () => "11111111-1111-4111-8111-111111111111",
    ...(options.serializeWorkbook === undefined ? {} : { serializeWorkbook: (_input: unknown, destination: string) => options.serializeWorkbook!(destination) }),
    ...(options.rename === undefined ? {} : { rename: options.rename }),
  });
  return { service, showSaveDialog, loadInput, historyStore, history };
}

describe("ExportService", () => {
  it("returns cancelled without building a workbook or writing history", async () => {
    const { service, showSaveDialog, loadInput, historyStore } = harness();

    await expect(service.save(selection)).resolves.toEqual({ status: "cancelled", path: null, recordCount: 0 });

    expect(showSaveDialog).toHaveBeenCalledWith("视频灵感雷达-20260817-030405.xlsx");
    expect(loadInput).not.toHaveBeenCalled();
    expect(historyStore.add).not.toHaveBeenCalled();
  });

  it("writes a reloadable workbook to a unique partial file, atomically renames it, then records history", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "灵感导出.xlsx");
    const { service, historyStore } = harness({ dialogResult: { canceled: false, filePath: destination } });

    await expect(service.save(selection)).resolves.toEqual({ status: "saved", path: destination, recordCount: 2 });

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

    await service.save(selection);

    await expect(access(unrelated)).resolves.toBeUndefined();
  });

  it("removes its partial file and does not record history when serialization fails", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "失败.xlsx");
    let partialPath = "";
    const { service, historyStore } = harness({
      dialogResult: { canceled: false, filePath: destination },
      serializeWorkbook: async (partial) => { partialPath = partial; await writeFile(partial, "partial", "utf8"); throw new Error("write failed"); },
    });

    await expect(service.save(selection)).rejects.toThrow("export-write-failed");

    await expect(access(partialPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(historyStore.add).not.toHaveBeenCalled();
  });

  it("maps access-denied replacement to file-in-use and removes its partial file", async () => {
    const directory = await tempDirectory();
    const destination = path.join(directory, "占用.xlsx");
    let partialPath = "";
    const { service, historyStore } = harness({
      dialogResult: { canceled: false, filePath: destination },
      serializeWorkbook: async (partial) => { partialPath = partial; await writeFile(partial, "partial", "utf8"); },
      rename: async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); },
    });

    await expect(service.save(selection)).rejects.toMatchObject({ name: "ExportSaveError", code: "file-in-use" } satisfies Partial<ExportSaveError>);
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

    await expect(service.save(selection)).resolves.toEqual({ status: "saved", path: fallback, recordCount: 2 });
    await expect(access(fallback)).resolves.toBeUndefined();
    expect(historyStore.add).toHaveBeenCalledWith(expect.objectContaining({ path: fallback }));
  });

  it("generates the exact fallback filename", () => {
    expect(generatedExportFilename(new Date("2026-08-17T03:04:05.000Z"))).toBe("视频灵感雷达-20260817-030405.xlsx");
  });
});
