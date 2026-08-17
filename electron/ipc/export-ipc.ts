import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";

import type { ExportService } from "../export/export-service";

export const EXPORT_CHANNELS = {
  preview: "radar:export:preview",
  save: "radar:export:save",
  history: "radar:export:history",
} as const;

const stableVideoKeySchema = z.string().min(3).max(2_200).refine((value) => /^(douyin|xiaohongshu):[^\s]+$/.test(value));
const selectionShape = {
  scope: z.enum(["current-filter", "selected-only"]),
  searchJobId: z.string().uuid().optional(),
  selectedVideoKeys: z.array(stableVideoKeySchema).max(400),
};
function refineSelection(selection: { scope: "current-filter" | "selected-only"; selectedVideoKeys: string[] }, context: z.RefinementCtx): void {
  if (new Set(selection.selectedVideoKeys).size !== selection.selectedVideoKeys.length) {
    context.addIssue({ code: "custom", path: ["selectedVideoKeys"], message: "Selected video keys must be unique" });
  }
  if (selection.scope === "current-filter" && selection.selectedVideoKeys.length !== 0) {
    context.addIssue({ code: "custom", path: ["selectedVideoKeys"], message: "Current-filter export cannot carry selected keys" });
  }
}
const selectionSchema = z.object(selectionShape).strict().superRefine(refineSelection);
const saveRequestSchema = z.object({
  ...selectionShape,
  snapshotToken: z.string().uuid(),
}).strict().superRefine(refineSelection);

interface Options {
  ipcMain: Pick<IpcMain, "handle">;
  service: Pick<ExportService, "preview" | "save" | "listHistory" | "beginSnapshotShutdown" | "clearSnapshots">;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
}

export interface ExportIpcLifecycle { shutdown(): Promise<void>; waitForIdle(): Promise<void>; }

export function registerExportIpc({ ipcMain, service, isTrustedSender }: Options): ExportIpcLifecycle {
  let shuttingDown = false;
  const active = new Set<Promise<unknown>>();
  const track = <T>(start: () => Promise<T>): Promise<T> => {
    if (shuttingDown) return Promise.reject(new Error("Export is shutting down"));
    let operation: Promise<T>;
    try { operation = start(); } catch (error) { return Promise.reject(error); }
    active.add(operation);
    void operation.finally(() => active.delete(operation)).catch(() => undefined);
    return operation;
  };
  const trusted = (event: IpcMainInvokeEvent) => { if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender"); };
  const one = (values: unknown[]) => { if (values.length !== 1) throw new Error("Unexpected IPC payload"); return values[0]; };
  const none = (values: unknown[]) => { if (values.length !== 0) throw new Error("Unexpected IPC payload"); };

  ipcMain.handle(EXPORT_CHANNELS.preview, (event, ...values: unknown[]) => {
    trusted(event); const selection = selectionSchema.parse(one(values)); return track(() => service.preview(selection));
  });
  ipcMain.handle(EXPORT_CHANNELS.save, (event, ...values: unknown[]) => {
    trusted(event); const selection = saveRequestSchema.parse(one(values)); return track(() => service.save(selection));
  });
  ipcMain.handle(EXPORT_CHANNELS.history, (event, ...values: unknown[]) => {
    trusted(event); none(values); if (shuttingDown) throw new Error("Export is shutting down"); return service.listHistory();
  });
  const waitForIdle = async () => { await Promise.allSettled([...active]); };
  return { waitForIdle, shutdown: async () => {
    shuttingDown = true;
    service.beginSnapshotShutdown();
    await waitForIdle();
    service.clearSnapshots();
  } };
}
