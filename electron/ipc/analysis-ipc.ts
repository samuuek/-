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

export function registerAnalysisIpc({ ipcMain, runtime, isTrustedSender }: RegisterAnalysisIpcOptions): void {
  let activeTaskId: string | null = null;
  const assertTrusted = (event: IpcMainInvokeEvent) => {
    if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender");
  };
  const assertNoPayload = (values: unknown[]) => {
    if (values.length !== 0) throw new Error("Unexpected IPC payload");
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
  ipcMain.handle(ANALYSIS_CHANNELS.generate, async (event, rawRequest: unknown) => {
    assertTrusted(event);
    const request = generationRequestSchema.parse(rawRequest);
    if (activeTaskId !== null) return { status: "busy" as const, activeTaskId };
    activeTaskId = request.taskId;
    try {
      return { status: "completed" as const, result: await runtime.generate(request) };
    } finally {
      if (activeTaskId === request.taskId) activeTaskId = null;
    }
  });
  ipcMain.handle(ANALYSIS_CHANNELS.cancel, (event, rawRequest: unknown) => {
    assertTrusted(event);
    const { taskId } = cancelRequestSchema.parse(rawRequest);
    if (activeTaskId !== taskId) return { cancelled: false };
    return { cancelled: runtime.cancel(taskId) };
  });
}
