import { randomUUID } from "node:crypto";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";

import type { ModelRuntime } from "../ai/model-runtime";
import type { StoredVideoAnalysis } from "../db/video-repository";
import type { VideoAnalysis } from "../../src/domain/analysis";

export const ANALYSIS_CHANNELS = {
  health: "radar:analysis:health",
  models: "radar:analysis:models",
  start: "radar:analysis:start",
  cancel: "radar:analysis:cancel",
  retry: "radar:analysis:retry",
  status: "radar:analysis:status",
  history: "radar:analysis:history",
  progress: "radar:analysis:progress",
} as const;

const uuidSchema = z.string().uuid();
const videoKeySchema = z.string().trim().min(3).max(2_200).refine((value) => /^(douyin|xiaohongshu):[^\s]+$/.test(value));
const startRequestSchema = z.object({ videoKey: videoKeySchema, allowLocalAudio: z.boolean() }).strict();
export type AnalysisPhase = "preparing" | "transcribing" | "analyzing" | "complete" | "failed" | "cancelled";

type RuntimeMetadata = Pick<ModelRuntime, "status" | "listModels" | "configuration">;
interface WorkflowService { analyze(videoKey: string, signal: AbortSignal, onPhase?: (phase: "transcribing" | "analyzing") => void, taskId?: string, allowLocalAudio?: boolean): Promise<VideoAnalysis> }
interface WorkflowRepository {
  findLatestAnalysis(videoKey: string): StoredVideoAnalysis | null;
  findAnalysisById(analysisId: string): StoredVideoAnalysis | null;
  listAnalysisHistory(videoKey: string): StoredVideoAnalysis[];
}
interface Options {
  ipcMain: Pick<IpcMain, "handle">;
  runtime: RuntimeMetadata;
  service: WorkflowService;
  repository: WorkflowRepository;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
  createTaskId?: () => string;
}
export interface AnalysisIpcLifecycle { shutdown(): Promise<void>; waitForIdle(): Promise<void> }

interface ActiveTask {
  taskId: string;
  videoKey: string;
  controller: AbortController;
  completion: Promise<void>;
  phase: "preparing" | "transcribing" | "analyzing";
}

export function registerAnalysisIpc({ ipcMain, runtime, service, repository, isTrustedSender, createTaskId = randomUUID }: Options): AnalysisIpcLifecycle {
  let active: ActiveTask | null = null;
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;
  let lastEvent: Record<string, unknown> | null = null;
  const assertTrusted = (event: IpcMainInvokeEvent) => { if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender"); };
  const noPayload = (values: unknown[]) => { if (values.length !== 0) throw new Error("Unexpected IPC payload"); };
  const onePayload = (values: unknown[]) => { if (values.length !== 1) throw new Error("Unexpected IPC payload"); return values[0]; };
  const notify = (event: IpcMainInvokeEvent, payload: unknown) => {
    if (typeof event.sender.isDestroyed === "function" && event.sender.isDestroyed()) return;
    try { event.sender.send(ANALYSIS_CHANNELS.progress, payload); } catch { /* renderer may close while persistence drains */ }
  };
  const start = (event: IpcMainInvokeEvent, request: { videoKey: string; allowLocalAudio: boolean }) => {
    const { videoKey, allowLocalAudio } = request;
    if (shuttingDown) return { status: "shutting-down" as const };
    if (active !== null) return { status: "busy" as const, activeTaskId: active.taskId, videoKey: active.videoKey };
    const taskId = uuidSchema.parse(createTaskId());
    const controller = new AbortController();
    const task = { taskId, videoKey, controller, completion: Promise.resolve(), phase: "preparing" as const } as ActiveTask;
    active = task;
    notify(event, { taskId, videoKey, phase: "preparing" as const });
    task.completion = service.analyze(videoKey, controller.signal, (phase) => { task.phase = phase; notify(event, { taskId, videoKey, phase }); }, taskId, allowLocalAudio)
      .then(() => {
        const stored = repository.findLatestAnalysis(videoKey);
        if (stored === null) throw new Error("analysis-persistence-missing");
        lastEvent = { taskId, videoKey, phase: "complete" as const, analysisId: stored.id, analysis: stored };
        notify(event, lastEvent);
      })
      .catch((error: unknown) => {
        const cancelled = controller.signal.aborted || (error as { name?: unknown }).name === "AbortError";
        lastEvent = cancelled
          ? { taskId, videoKey, phase: "cancelled" as const }
          : { taskId, videoKey, phase: "failed" as const, error: "analysis-failed" as const };
        notify(event, lastEvent);
      })
      .finally(() => { if (active === task) active = null; });
    return { status: "started" as const, taskId, videoKey };
  };

  ipcMain.handle(ANALYSIS_CHANNELS.health, async (event, ...values: unknown[]) => { assertTrusted(event); noPayload(values); return { status: await runtime.status(), configuration: runtime.configuration() }; });
  ipcMain.handle(ANALYSIS_CHANNELS.models, (event, ...values: unknown[]) => { assertTrusted(event); noPayload(values); return runtime.listModels(); });
  ipcMain.handle(ANALYSIS_CHANNELS.start, (event, ...values: unknown[]) => { assertTrusted(event); return start(event, startRequestSchema.parse(onePayload(values))); });
  ipcMain.handle(ANALYSIS_CHANNELS.cancel, (event, ...values: unknown[]) => {
    assertTrusted(event); const taskId = uuidSchema.parse(onePayload(values));
    if (active?.taskId !== taskId) return { cancelled: false };
    active.controller.abort(); return { cancelled: true };
  });
  ipcMain.handle(ANALYSIS_CHANNELS.retry, (event, ...values: unknown[]) => {
    assertTrusted(event); const analysisId = uuidSchema.parse(onePayload(values));
    const previous = repository.findAnalysisById(analysisId);
    if (previous === null) return { status: "not-found" as const };
    return start(event, { videoKey: previous.videoKey, allowLocalAudio: false });
  });
  ipcMain.handle(ANALYSIS_CHANNELS.status, (event, ...values: unknown[]) => {
    assertTrusted(event); noPayload(values);
    return active === null ? { status: "idle" as const, lastEvent } : { status: "running" as const, taskId: active.taskId, videoKey: active.videoKey, phase: active.phase };
  });
  ipcMain.handle(ANALYSIS_CHANNELS.history, (event, ...values: unknown[]) => { assertTrusted(event); return repository.listAnalysisHistory(videoKeySchema.parse(onePayload(values))); });

  return {
    waitForIdle: () => active?.completion ?? Promise.resolve(),
    shutdown: () => {
      if (shutdownPromise !== null) return shutdownPromise;
      shuttingDown = true;
      const running = active;
      running?.controller.abort();
      shutdownPromise = running?.completion ?? Promise.resolve();
      return shutdownPromise;
    },
  };
}
