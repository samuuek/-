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
  const lifecycle = registerAnalysisIpc({ ipcMain: ipcMain as never, runtime, isTrustedSender: () => trusted });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: {} }, ...args);
  return { invoke, runtime, lifecycle };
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
    await expect(invoke(ANALYSIS_CHANNELS.generate, {
      taskId: "00000000-0000-4000-8000-000000000001", model: "m", prompt: "p",
    }, "unexpected")).rejects.toThrow("Unexpected IPC payload");
    expect(() => invoke(ANALYSIS_CHANNELS.cancel, {
      taskId: "00000000-0000-4000-8000-000000000001",
    }, "unexpected")).toThrow("Unexpected IPC payload");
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

  it("idempotently shuts down, cancels the active task, drains it, and rejects new work", async () => {
    let rejectGeneration!: (reason: unknown) => void;
    const pending = new Promise<never>((_resolve, reject) => { rejectGeneration = reject; });
    const { invoke, runtime, lifecycle } = harness();
    runtime.generate.mockReturnValueOnce(pending);
    runtime.cancel.mockImplementationOnce(() => {
      rejectGeneration(new DOMException("cancelled", "AbortError"));
      return true;
    });
    const request = { taskId: "00000000-0000-4000-8000-000000000001", model: "qwen2.5:3b", prompt: "private" };
    const active = invoke(ANALYSIS_CHANNELS.generate, request);
    const activeExpectation = expect(active).rejects.toMatchObject({ name: "AbortError" });

    const firstShutdown = lifecycle.shutdown();
    const secondShutdown = lifecycle.shutdown();
    expect(firstShutdown).toBe(secondShutdown);
    await expect(invoke(ANALYSIS_CHANNELS.generate, { ...request, taskId: "00000000-0000-4000-8000-000000000002" })).resolves.toEqual({ status: "shutting-down" });
    await Promise.all([firstShutdown, lifecycle.waitForIdle(), activeExpectation]);
    expect(runtime.cancel).toHaveBeenCalledOnce();
    expect(runtime.cancel).toHaveBeenCalledWith(request.taskId);
  });

  it("does not let an older task terminal clear a newer lifecycle state", async () => {
    const { invoke, lifecycle } = harness();
    await expect(invoke(ANALYSIS_CHANNELS.generate, {
      taskId: "00000000-0000-4000-8000-000000000001", model: "qwen2.5:3b", prompt: "p",
    })).resolves.toMatchObject({ status: "completed" });
    await lifecycle.shutdown();
    await expect(invoke(ANALYSIS_CHANNELS.generate, {
      taskId: "00000000-0000-4000-8000-000000000002", model: "qwen2.5:3b", prompt: "p",
    })).resolves.toEqual({ status: "shutting-down" });
  });
});
