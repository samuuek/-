import { randomUUID } from "node:crypto";
import { rename as renameFile, rm } from "node:fs/promises";
import path from "node:path";

import { buildWorkbook, type ExportInput, type ExportScope } from "./workbook-builder";

export interface ExportSelection {
  scope: ExportScope;
  searchJobId?: string;
  selectedVideoKeys: string[];
}

export interface ExportSaveRequest extends ExportSelection {
  snapshotToken: string;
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
  snapshotToken: string;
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
  | { status: "saved-with-warning"; path: string; recordCount: number; warning: "history-unavailable" }
  | { status: "cancelled"; path: null; recordCount: 0 };

export type ExportSaveErrorCode =
  | "file-in-use"
  | "export-write-failed"
  | "empty-selection"
  | "snapshot-not-found"
  | "snapshot-expired"
  | "snapshot-mismatch"
  | "export-shutting-down";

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
  createSnapshotToken?: () => string;
  snapshotTtlMs?: number;
  maxSnapshots?: number;
  scheduleSnapshotExpiry?: (callback: () => void, delayMs: number) => SnapshotExpiryHandle;
  serializeWorkbook?: (input: ExportInput, destination: string) => Promise<void>;
  rename?: (source: string, destination: string) => Promise<void>;
}

interface ExportSnapshot {
  selection: ExportSelection;
  input: ExportInput;
  generatedAt: string;
  expiresAt: number;
  expiryHandle: SnapshotExpiryHandle | null;
}

interface SnapshotExpiryHandle { cancel(): void; unref?(): void; }

const SHEETS = ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"] as const;
const DEFAULT_SNAPSHOT_TTL_MS = 5 * 60 * 1_000;
const DEFAULT_MAX_SNAPSHOTS = 8;

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

function scheduleSnapshotExpiry(callback: () => void, delayMs: number): SnapshotExpiryHandle {
  const timer = setTimeout(callback, delayMs);
  return { cancel: () => clearTimeout(timer), unref: () => timer.unref() };
}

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

function copySelection(selection: ExportSelection): ExportSelection {
  return {
    scope: selection.scope,
    ...(selection.searchJobId === undefined ? {} : { searchJobId: selection.searchJobId }),
    selectedVideoKeys: [...selection.selectedVideoKeys],
  };
}

function sameSelection(left: ExportSelection, right: ExportSelection): boolean {
  if (left.scope !== right.scope || left.searchJobId !== right.searchJobId) return false;
  if (left.selectedVideoKeys.length !== right.selectedVideoKeys.length) return false;
  const leftKeys = [...left.selectedVideoKeys].sort();
  const rightKeys = [...right.selectedVideoKeys].sort();
  return leftKeys.every((key, index) => key === rightKeys[index]);
}

export class ExportService {
  readonly #options: ExportServiceOptions;
  readonly #snapshots = new Map<string, ExportSnapshot>();
  #acceptingSnapshots = true;

  constructor(options: ExportServiceOptions) { this.#options = options; }

  async preview(selection: ExportSelection): Promise<ExportPreview> {
    if (!this.#acceptingSnapshots) throw new ExportSaveError("export-shutting-down");
    const now = (this.#options.now ?? (() => new Date()))();
    this.#pruneExpiredSnapshots(now.getTime());
    const generatedAt = now.toISOString();
    const input = structuredClone(await this.#options.loadInput(selection, generatedAt));
    if (!this.#acceptingSnapshots) throw new ExportSaveError("export-shutting-down");
    const committedAt = (this.#options.now ?? (() => new Date()))().getTime();
    this.#pruneExpiredSnapshots(committedAt);
    const maxSnapshots = positiveInteger(this.#options.maxSnapshots, DEFAULT_MAX_SNAPSHOTS);
    while (this.#snapshots.size >= maxSnapshots) {
      const oldestToken = this.#snapshots.keys().next().value as string | undefined;
      if (oldestToken === undefined) break;
      this.#deleteSnapshot(oldestToken);
    }
    const summary = counts(input);
    let snapshotToken = "";
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = (this.#options.createSnapshotToken ?? randomUUID)();
      if (!this.#snapshots.has(candidate)) { snapshotToken = candidate; break; }
    }
    if (snapshotToken === "") throw new Error("Could not allocate a unique export snapshot token");
    const ttlMs = positiveInteger(this.#options.snapshotTtlMs, DEFAULT_SNAPSHOT_TTL_MS);
    const snapshot: ExportSnapshot = {
      selection: copySelection(selection),
      input,
      generatedAt,
      expiresAt: committedAt + ttlMs,
      expiryHandle: null,
    };
    this.#snapshots.set(snapshotToken, snapshot);
    const expiryHandle = (this.#options.scheduleSnapshotExpiry ?? scheduleSnapshotExpiry)(
      () => this.#deleteSnapshot(snapshotToken, false),
      ttlMs,
    );
    snapshot.expiryHandle = expiryHandle;
    expiryHandle.unref?.();
    return {
      scope: selection.scope,
      counts: summary,
      sheets: [...SHEETS],
      canSave: selection.scope === "current-filter" ? summary.results > 0 : selection.selectedVideoKeys.length > 0 && summary.results > 0,
      snapshotToken,
    };
  }

  async save(selection: ExportSaveRequest): Promise<ExportResult> {
    const now = (this.#options.now ?? (() => new Date()))();
    const snapshot = this.#snapshots.get(selection.snapshotToken);
    if (snapshot === undefined) throw new ExportSaveError("snapshot-not-found");
    if (snapshot.expiresAt <= now.getTime()) {
      this.#deleteSnapshot(selection.snapshotToken);
      throw new ExportSaveError("snapshot-expired");
    }
    if (!sameSelection(snapshot.selection, selection)) throw new ExportSaveError("snapshot-mismatch");
    this.#deleteSnapshot(selection.snapshotToken);
    if (selection.scope === "selected-only" && selection.selectedVideoKeys.length === 0) {
      throw new ExportSaveError("empty-selection");
    }
    const selected = await this.#options.showSaveDialog(generatedExportFilename(now));
    if (selected.canceled || selected.filePath === undefined) {
      return { status: "cancelled", path: null, recordCount: 0 };
    }
    const destination = path.extname(selected.filePath).toLowerCase() === ".xlsx"
      ? selected.filePath
      : `${selected.filePath}.xlsx`;
    let finalDestination = destination;
    const generatedAt = snapshot.generatedAt;
    const input = snapshot.input;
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
    try {
      this.#options.historyStore.add({
        id,
        path: finalDestination,
        scope: selection.scope,
        counts: summary,
        recordCount: summary.results,
        generatedAt,
      });
    } catch {
      return { status: "saved-with-warning", path: finalDestination, recordCount: summary.results, warning: "history-unavailable" };
    }
    return { status: "saved", path: finalDestination, recordCount: summary.results };
  }

  listHistory(): ExportHistoryEntry[] { return this.#options.historyStore.list(); }

  beginSnapshotShutdown(): void {
    this.#acceptingSnapshots = false;
    this.clearSnapshots();
  }

  clearSnapshots(): void {
    for (const token of [...this.#snapshots.keys()]) this.#deleteSnapshot(token);
  }

  #pruneExpiredSnapshots(now: number): void {
    for (const [token, snapshot] of this.#snapshots) {
      if (snapshot.expiresAt <= now) this.#deleteSnapshot(token);
    }
  }

  #deleteSnapshot(token: string, cancelExpiry = true): void {
    const snapshot = this.#snapshots.get(token);
    if (snapshot === undefined) return;
    this.#snapshots.delete(token);
    if (cancelExpiry) snapshot.expiryHandle?.cancel();
    snapshot.expiryHandle = null;
  }
}
