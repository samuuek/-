import { randomUUID } from "node:crypto";
import { rename as renameFile, rm } from "node:fs/promises";
import path from "node:path";

import { buildWorkbook, type ExportInput, type ExportScope } from "./workbook-builder";

export interface ExportSelection {
  scope: ExportScope;
  searchJobId?: string;
  selectedVideoKeys: string[];
}

export interface ExportCounts {
  results: number;
  analyses: number;
  trendingTopics: number;
  trendingVideos: number;
}

export interface ExportPreview {
  scope: ExportScope;
  counts: ExportCounts;
  sheets: ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"];
  canSave: boolean;
}

export interface ExportHistoryEntry {
  id: string;
  path: string;
  scope: ExportScope;
  counts: ExportCounts;
  recordCount: number;
  generatedAt: string;
}

export type ExportResult =
  | { status: "saved"; path: string; recordCount: number }
  | { status: "cancelled"; path: null; recordCount: 0 };

export type ExportSaveErrorCode = "file-in-use" | "export-write-failed" | "empty-selection";

export class ExportSaveError extends Error {
  override readonly name = "ExportSaveError";
  constructor(readonly code: ExportSaveErrorCode) { super(code); }
}

interface ExportHistoryStore {
  add(entry: ExportHistoryEntry): void;
  list(): ExportHistoryEntry[];
}

interface ExportServiceOptions {
  showSaveDialog(defaultFilename: string): Promise<{ canceled: boolean; filePath?: string }>;
  loadInput(selection: ExportSelection, generatedAt: string): Promise<ExportInput>;
  historyStore: ExportHistoryStore;
  now?: () => Date;
  createId?: () => string;
  serializeWorkbook?: (input: ExportInput, destination: string) => Promise<void>;
  rename?: (source: string, destination: string) => Promise<void>;
}

const SHEETS = ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"] as const;

function two(value: number): string { return String(value).padStart(2, "0"); }

export function generatedExportFilename(date: Date): string {
  return `视频灵感雷达-${date.getUTCFullYear()}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}-${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}.xlsx`;
}

function counts(input: ExportInput): ExportCounts {
  return {
    results: input.results.length,
    analyses: input.analyses.length,
    trendingTopics: input.trendingTopics.length,
    trendingVideos: input.trendingVideos.length,
  };
}

function isFileInUse(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EACCES" || code === "EPERM" || code === "EBUSY";
}

export class ExportService {
  readonly #options: ExportServiceOptions;

  constructor(options: ExportServiceOptions) { this.#options = options; }

  async preview(selection: ExportSelection): Promise<ExportPreview> {
    const input = await this.#options.loadInput(selection, (this.#options.now ?? (() => new Date()))().toISOString());
    const summary = counts(input);
    return {
      scope: selection.scope,
      counts: summary,
      sheets: [...SHEETS],
      canSave: selection.scope === "current-filter" ? summary.results > 0 : selection.selectedVideoKeys.length > 0 && summary.results > 0,
    };
  }

  async save(selection: ExportSelection): Promise<ExportResult> {
    if (selection.scope === "selected-only" && selection.selectedVideoKeys.length === 0) {
      throw new ExportSaveError("empty-selection");
    }
    const now = (this.#options.now ?? (() => new Date()))();
    const selected = await this.#options.showSaveDialog(generatedExportFilename(now));
    if (selected.canceled || selected.filePath === undefined) {
      return { status: "cancelled", path: null, recordCount: 0 };
    }
    const destination = path.extname(selected.filePath).toLowerCase() === ".xlsx"
      ? selected.filePath
      : `${selected.filePath}.xlsx`;
    let finalDestination = destination;
    const generatedAt = now.toISOString();
    const input = await this.#options.loadInput(selection, generatedAt);
    if (input.results.length === 0) throw new ExportSaveError("empty-selection");
    const id = (this.#options.createId ?? randomUUID)();
    const partial = `${destination}.${id}.partial`;
    const serialize = this.#options.serializeWorkbook ?? (async (workbookInput, target) => {
      const workbook = await buildWorkbook(workbookInput);
      await workbook.xlsx.writeFile(target);
    });
    try {
      await serialize(input, partial);
      for (let collision = 0; ; collision += 1) {
        try {
          await (this.#options.rename ?? renameFile)(partial, finalDestination);
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST" && collision < 99) {
            const parsed = path.parse(destination);
            finalDestination = path.join(parsed.dir, `${parsed.name} (${collision + 1})${parsed.ext}`);
            continue;
          }
          throw new ExportSaveError(isFileInUse(error) ? "file-in-use" : "export-write-failed");
        }
      }
    } catch (error) {
      await rm(partial, { force: true }).catch(() => undefined);
      if (error instanceof ExportSaveError) throw error;
      throw new ExportSaveError("export-write-failed");
    }
    const summary = counts(input);
    this.#options.historyStore.add({
      id,
      path: finalDestination,
      scope: selection.scope,
      counts: summary,
      recordCount: summary.results,
      generatedAt,
    });
    return { status: "saved", path: finalDestination, recordCount: summary.results };
  }

  listHistory(): ExportHistoryEntry[] { return this.#options.historyStore.list(); }
}
