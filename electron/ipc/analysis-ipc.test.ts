import { describe, expect, it, vi } from "vitest";

import { ANALYSIS_CHANNELS, registerAnalysisIpc } from "./analysis-ipc";

const taskId = "00000000-0000-4000-8000-000000000001";
const analysisId = "00000000-0000-4000-8000-000000000002";
const videoKey = "douyin:work-001";
const startRequest = { videoKey, allowLocalAudio: false };

function harness(trusted = true) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const send = vi.fn();
  const ipcMain = { handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler)) };
  const runtime = {
    status: vi.fn(async () => ({ state: "ready" as const, selectedModel: "qwen2.5:3b" })),
    listModels: vi.fn(async () => []),
    configuration: vi.fn(() => ({ endpoint: "http://127.0.0.1:11434", selectedModel: "qwen2.5:3b", storageDirectory: "models" })),
  };
  const analysis = { completeness: "full", sourceText: { mode: "caption", text: "证据" }, summary: "摘要" };
  const stored = { id: analysisId, videoKey, analysis, createdAt: "2026-08-17T00:00:00.000Z" };
  const service = { analyze: vi.fn(async (_key: string, _signal: AbortSignal, onPhase?: (phase: string) => void) => {
    onPhase?.("transcribing");
    onPhase?.("analyzing");
    return stored;
  }) };
  const repository = {
    findLatestAnalysis: vi.fn(() => stored),
    findAnalysisById: vi.fn(() => stored),
    listAnalysisHistory: vi.fn(() => [stored]),
  };
  const lifecycle = registerAnalysisIpc({
    ipcMain: ipcMain as never, runtime, service: service as never, repository: repository as never,
    createTaskId: () => taskId, isTrustedSender: () => trusted,
  });
  const event = { sender: { send, isDestroyed: () => false } };
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  return { invoke, runtime, service, repository, lifecycle, send };
}

describe("analysis workflow IPC", () => {
  it("rejects untrusted senders and strictly validates every renderer payload", async () => {
    const untrusted = harness(false);
    expect(() => untrusted.invoke(ANALYSIS_CHANNELS.start, startRequest)).toThrow("Unauthorized IPC sender");
    expect(untrusted.service.analyze).not.toHaveBeenCalled();

    const { invoke } = harness();
    await expect(invoke(ANALYSIS_CHANNELS.health, "extra")).rejects.toThrow("Unexpected IPC payload");
    expect(() => invoke(ANALYSIS_CHANNELS.start, startRequest, "extra")).toThrow("Unexpected IPC payload");
    expect(() => invoke(ANALYSIS_CHANNELS.start, { videoKey: "javascript:alert(1)", allowLocalAudio: false })).toThrow();
    expect(() => invoke(ANALYSIS_CHANNELS.start, { videoKey, allowLocalAudio: false, extra: true })).toThrow();
    expect(() => invoke(ANALYSIS_CHANNELS.start, { videoKey, allowLocalAudio: "yes" })).toThrow();
    expect(() => invoke(ANALYSIS_CHANNELS.cancel, "bad")).toThrow();
    expect(() => invoke(ANALYSIS_CHANNELS.retry, "bad")).toThrow();
    expect(() => invoke(ANALYSIS_CHANNELS.history, { videoKey })).toThrow();
  });

  it("starts one task, reports phases with the same identity, and exposes status/history", async () => {
    const { invoke, service, send } = harness();
    expect(invoke(ANALYSIS_CHANNELS.start, startRequest)).toEqual({ status: "started", taskId, videoKey });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.analyze).toHaveBeenCalledWith(videoKey, expect.any(AbortSignal), expect.any(Function), taskId, false);
    expect(send.mock.calls.map((call) => call[1])).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId, videoKey, phase: "preparing" }),
      expect.objectContaining({ taskId, videoKey, phase: "transcribing" }),
      expect.objectContaining({ taskId, videoKey, phase: "analyzing" }),
      expect.objectContaining({ taskId, videoKey, phase: "complete", analysisId }),
    ]));
    expect(invoke(ANALYSIS_CHANNELS.status)).toEqual({ status: "idle", lastEvent: expect.objectContaining({ taskId, videoKey, phase: "complete" }) });
    expect(invoke(ANALYSIS_CHANNELS.history, videoKey)).toHaveLength(1);
  });

  it("reports the exact analysis saved by this task when an older record has a future timestamp", async () => {
    const currentId = "00000000-0000-4000-8000-000000000003";
    const current = {
      id: currentId,
      videoKey,
      analysis: { completeness: "full", sourceText: { mode: "caption", text: "本次证据" }, summary: "本次摘要" },
      createdAt: "2026-08-17T00:00:00.000Z",
    };
    const futureOld = {
      id: analysisId,
      videoKey,
      analysis: { completeness: "full", sourceText: { mode: "caption", text: "旧证据" }, summary: "旧摘要" },
      createdAt: "2099-01-01T00:00:00.000Z",
    };
    const { invoke, service, repository, lifecycle, send } = harness();
    service.analyze.mockResolvedValueOnce(current as never);
    repository.findLatestAnalysis.mockReturnValueOnce(futureOld);

    invoke(ANALYSIS_CHANNELS.start, startRequest);
    await lifecycle.waitForIdle();

    expect(send).toHaveBeenCalledWith(ANALYSIS_CHANNELS.progress, expect.objectContaining({
      taskId,
      phase: "complete",
      analysisId: currentId,
      analysis: current,
    }));
    expect(repository.findLatestAnalysis).not.toHaveBeenCalled();
  });

  it("enforces one active task, cancels only the matching identity, and permits retry by analysis id", async () => {
    let reject!: (error: unknown) => void;
    const pending = new Promise<never>((_resolve, rejectPromise) => { reject = rejectPromise; });
    const first = harness();
    first.service.analyze.mockImplementationOnce((_key, signal) => new Promise((_resolve, rejectPromise) => {
      signal.addEventListener("abort", () => rejectPromise(new DOMException("cancelled", "AbortError")), { once: true });
    }));
    await first.invoke(ANALYSIS_CHANNELS.start, { videoKey, allowLocalAudio: true });
    expect(first.invoke(ANALYSIS_CHANNELS.start, { videoKey: "xiaohongshu:work-002", allowLocalAudio: false })).toEqual({ status: "busy", activeTaskId: taskId, videoKey });
    expect(first.invoke(ANALYSIS_CHANNELS.cancel, analysisId)).toEqual({ cancelled: false });
    expect(first.invoke(ANALYSIS_CHANNELS.cancel, taskId)).toEqual({ cancelled: true });
    await first.lifecycle.waitForIdle();
    expect(first.send).toHaveBeenCalledWith(ANALYSIS_CHANNELS.progress, expect.objectContaining({ taskId, phase: "cancelled" }));

    const second = harness();
    expect(second.invoke(ANALYSIS_CHANNELS.retry, analysisId)).toEqual({ status: "started", taskId, videoKey });
    await second.lifecycle.waitForIdle();
    expect(second.repository.findAnalysisById).toHaveBeenCalledWith(analysisId);
    expect(second.service.analyze).toHaveBeenCalledWith(videoKey, expect.any(AbortSignal), expect.any(Function), taskId, false);
    void pending.catch(() => undefined); reject(new Error("unused"));
  });

  it("reports typed failures without exposing raw model output and shuts down idempotently", async () => {
    const { invoke, service, lifecycle, send } = harness();
    service.analyze.mockRejectedValueOnce(new Error("SECRET raw model response"));
    await invoke(ANALYSIS_CHANNELS.start, startRequest);
    await lifecycle.waitForIdle();
    expect(JSON.stringify(send.mock.calls)).not.toContain("SECRET");
    expect(send).toHaveBeenCalledWith(ANALYSIS_CHANNELS.progress, expect.objectContaining({ phase: "failed", error: "analysis-failed" }));
    const first = lifecycle.shutdown();
    expect(lifecycle.shutdown()).toBe(first);
    await first;
    expect(invoke(ANALYSIS_CHANNELS.start, startRequest)).toEqual({ status: "shutting-down" });
  });

  it("retains the latest terminal event for renderer reconciliation without leaking failure details", async () => {
    const { invoke, service, lifecycle } = harness();
    service.analyze.mockRejectedValueOnce(new Error("SECRET"));
    invoke(ANALYSIS_CHANNELS.start, { videoKey, allowLocalAudio: true });
    await lifecycle.waitForIdle();
    expect(invoke(ANALYSIS_CHANNELS.status)).toEqual({ status: "idle", lastEvent: { taskId, videoKey, phase: "failed", error: "analysis-failed" } });
  });
});
