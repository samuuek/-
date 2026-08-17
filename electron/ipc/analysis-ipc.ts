import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";

import type { ModelRuntime } from "../ai/model-runtime";

export const ANALYSIS_CHANNELS = {
  health: "radar:analysis:health",
  models: "radar:analysis:models",
  generate: "radar:analysis:generate",
  cancel: "radar:analysis:cancel",
} as const;

const taskIdSchema = z.string().uuid();
const generationRequestSchema = z.object({
  taskId: taskIdSchema,
  model: z.string().trim().min(1).max(200),
  prompt: z.string().min(1).max(200_000),
}).strict();
const cancelRequestSchema = z.object({ taskId: taskIdSchema }).strict();

type AnalysisRuntime = Pick<ModelRuntime, "status" | "listModels" | "configuration" | "generate" | "cancel">;

interface RegisterAnalysisIpcOptions {
  ipcMain: Pick<IpcMain, "handle">;
  runtime: AnalysisRuntime;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
}

export interface AnalysisIpcLifecycle {
  shutdown(): Promise<void>;
  waitForIdle(): Promise<void>;
}

type GenerationResult =
  | { status: "completed"; result: Awaited<ReturnType<AnalysisRuntime["generate"]>> }
  | { status: "busy"; activeTaskId: string }
  | { status: "shutting-down" };

interface ActiveTask {
  taskId: string;
  completion: Promise<GenerationResult>;
  settled: Promise<void>;
}

export function registerAnalysisIpc({ ipcMain, runtime, isTrustedSender }: RegisterAnalysisIpcOptions): AnalysisIpcLifecycle {
  let active: ActiveTask | null = null;
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;
  const assertTrusted = (event: IpcMainInvokeEvent) => {
    if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender");
  };
  const assertNoPayload = (values: unknown[]) => {
    if (values.length !== 0) throw new Error("Unexpected IPC payload");
  };
  const parseSinglePayload = (values: unknown[]) => {
    if (values.length !== 1) throw new Error("Unexpected IPC payload");
    return values[0];
  };

  ipcMain.handle(ANALYSIS_CHANNELS.health, async (event, ...values: unknown[]) => {
    assertTrusted(event);
    assertNoPayload(values);
    return { status: await runtime.status(), configuration: runtime.configuration() };
  });
  ipcMain.handle(ANALYSIS_CHANNELS.models, (event, ...values: unknown[]) => {
    assertTrusted(event);
    assertNoPayload(values);
    return runtime.listModels();
  });
  ipcMain.handle(ANALYSIS_CHANNELS.generate, async (event, ...values: unknown[]) => {
    assertTrusted(event);
    const rawRequest = parseSinglePayload(values);
    const request = generationRequestSchema.parse(rawRequest);
    if (shuttingDown) return { status: "shutting-down" as const };
    if (active !== null) return { status: "busy" as const, activeTaskId: active.taskId };
    const task = { taskId: request.taskId } as ActiveTask;
    active = task;
    task.completion = (async () => {
      try {
        return { status: "completed" as const, result: await runtime.generate(request) };
      } finally {
        if (active === task) active = null;
      }
    })();
    task.settled = task.completion.then(() => undefined, () => undefined);
    return task.completion;
  });
  ipcMain.handle(ANALYSIS_CHANNELS.cancel, (event, ...values: unknown[]) => {
    assertTrusted(event);
    const rawRequest = parseSinglePayload(values);
    const { taskId } = cancelRequestSchema.parse(rawRequest);
    if (active?.taskId !== taskId) return { cancelled: false };
    return { cancelled: runtime.cancel(taskId) };
  });

  return {
    waitForIdle: () => active?.settled ?? Promise.resolve(),
    shutdown: () => {
      if (shutdownPromise !== null) return shutdownPromise;
      shuttingDown = true;
      const running = active;
      if (running !== null) {
        try { runtime.cancel(running.taskId); } catch { /* generation timeout still bounds the drain */ }
      }
      shutdownPromise = running?.settled ?? Promise.resolve();
      return shutdownPromise;
    },
  };
}
