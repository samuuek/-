import { describe, expect, it, vi } from "vitest";

import { ANALYSIS_CHANNELS, registerAnalysisIpc } from "./analysis-ipc";

function harness(trusted = true) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = { handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler)) };
  const runtime = {
    status: vi.fn(async () => ({ state: "ready" as const, selectedModel: "qwen2.5:3b" })),
    listModels: vi.fn(async () => []),
    configuration: vi.fn(() => ({ endpoint: "http://127.0.0.1:11434", selectedModel: "qwen2.5:3b", storageDirectory: "models" })),
    generate: vi.fn(async () => ({ model: "qwen2.5:3b", response: "{}" })),
    cancel: vi.fn(() => true),
  };
  registerAnalysisIpc({ ipcMain: ipcMain as never, runtime, isTrustedSender: () => trusted });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: {} }, ...args);
  return { invoke, runtime };
}

describe("analysis IPC", () => {
  it("rejects untrusted senders before touching the runtime", async () => {
    const { invoke, runtime } = harness(false);
    await expect(invoke(ANALYSIS_CHANNELS.health)).rejects.toThrow("Unauthorized IPC sender");
    expect(runtime.status).not.toHaveBeenCalled();
  });

  it("exposes health and model metadata", async () => {
    const { invoke } = harness();
    await expect(invoke(ANALYSIS_CHANNELS.health)).resolves.toEqual({
      status: { state: "ready", selectedModel: "qwen2.5:3b" },
      configuration: { endpoint: "http://127.0.0.1:11434", selectedModel: "qwen2.5:3b", storageDirectory: "models" },
    });
    await expect(invoke(ANALYSIS_CHANNELS.models)).resolves.toEqual([]);
  });

  it("strictly validates generation and cancellation payloads", async () => {
    const { invoke, runtime } = harness();
    await expect(invoke(ANALYSIS_CHANNELS.health, { unexpected: true })).rejects.toThrow();
    expect(() => invoke(ANALYSIS_CHANNELS.models, "unexpected")).toThrow();
    await expect(invoke(ANALYSIS_CHANNELS.generate, { taskId: "bad", model: "m", prompt: "p" })).rejects.toThrow();
    expect(() => invoke(ANALYSIS_CHANNELS.cancel, { taskId: "00000000-0000-4000-8000-000000000001", extra: true })).toThrow();
    expect(runtime.generate).not.toHaveBeenCalled();
  });

  it("enforces one generation task and cancels only the matching task", async () => {
    let release!: (value: { model: string; response: string }) => void;
    const pending = new Promise<{ model: string; response: string }>((resolve) => { release = resolve; });
    const { invoke, runtime } = harness();
    runtime.generate.mockReturnValueOnce(pending);
    const request = { taskId: "00000000-0000-4000-8000-000000000001", model: "qwen2.5:3b", prompt: "private" };
    const first = invoke(ANALYSIS_CHANNELS.generate, request);
    await expect(invoke(ANALYSIS_CHANNELS.generate, { ...request, taskId: "00000000-0000-4000-8000-000000000002" })).resolves.toEqual({ status: "busy", activeTaskId: request.taskId });
    expect(invoke(ANALYSIS_CHANNELS.cancel, { taskId: "00000000-0000-4000-8000-000000000099" })).toEqual({ cancelled: false });
    expect(invoke(ANALYSIS_CHANNELS.cancel, { taskId: request.taskId })).toEqual({ cancelled: true });
    release({ model: "qwen2.5:3b", response: "{}" });
    await expect(first).resolves.toEqual({ status: "completed", result: { model: "qwen2.5:3b", response: "{}" } });
  });
});
