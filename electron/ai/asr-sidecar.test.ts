import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AsrSidecar, AsrSidecarError } from "./asr-sidecar";

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 4242;
  kill = vi.fn(() => true);
}

const executable = path.resolve("test-bin", "radar-asr.exe");
const mediaPath = path.resolve("test-media", "audio.wav");

afterEach(() => vi.useRealTimers());

describe("AsrSidecar", () => {
  it("uses a direct no-shell process invocation and parses the allowlisted JSON result", async () => {
    const child = new FakeChild();
    const spawn = vi.fn(() => child);
    const sidecar = new AsrSidecar({ executable, spawn, processTreeTerminator: async () => undefined });
    const pending = sidecar.transcribe(mediaPath, new AbortController().signal);
    child.stdout.end(JSON.stringify({ text: "识别出的文本", language: "zh" }));
    child.emit("exit", 0, null);

    await expect(pending).resolves.toEqual({ text: "识别出的文本", language: "zh" });
    expect(spawn).toHaveBeenCalledWith(executable, ["--input", mediaPath, "--format", "json"], expect.objectContaining({ shell: false, windowsHide: true }));
  });

  it("passes only the trusted absolute model path when production config supplies one", async () => {
    const child = new FakeChild(); const spawn = vi.fn(() => child);
    const modelPath = path.resolve("test-model", "model.bin");
    const sidecar = new AsrSidecar({ executable, modelPath, spawn, processTreeTerminator: async () => undefined });
    const pending = sidecar.transcribe(mediaPath, new AbortController().signal);
    child.stdout.end(JSON.stringify({ text: "识别文本", language: "zh" })); child.emit("exit", 0, null);
    await pending;
    expect(spawn).toHaveBeenCalledWith(executable, ["--input", mediaPath, "--model", modelPath, "--format", "json"], expect.objectContaining({ shell: false }));
  });

  it("rejects a relative executable or media path before spawning", async () => {
    expect(() => new AsrSidecar({ executable: "relative.exe", spawn: vi.fn(), processTreeTerminator: async () => undefined })).toThrow(AsrSidecarError);
    const spawn = vi.fn();
    const sidecar = new AsrSidecar({ executable, spawn, processTreeTerminator: async () => undefined });
    await expect(sidecar.transcribe("relative.wav", new AbortController().signal)).rejects.toBeInstanceOf(AsrSidecarError);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("on timeout terminates the whole managed process tree and waits for confirmed exit before rejecting", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    let confirmTreeExit!: () => void;
    const processTreeTerminator = vi.fn(() => new Promise<void>((resolve) => { confirmTreeExit = resolve; }));
    const sidecar = new AsrSidecar({ executable, timeoutMs: 50, terminationTimeoutMs: 25, spawn: () => child, processTreeTerminator });
    const pending = sidecar.transcribe(mediaPath, new AbortController().signal);
    let settled = false;
    const observed = pending.then(
      (value) => ({ status: "resolved" as const, value }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    ).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(50);
    expect(processTreeTerminator).toHaveBeenCalledWith(child, "timeout");
    expect(settled).toBe(false);
    expect(() => child.emit("error", new Error("pending child error"))).not.toThrow();
    expect(() => child.stdout.emit("error", new Error("pending stdout error"))).not.toThrow();
    expect(() => child.stderr.emit("error", new Error("pending stderr error"))).not.toThrow();
    confirmTreeExit();
    await expect(observed).resolves.toMatchObject({ status: "rejected", error: { code: "timeout" } });
    expect(child.kill).not.toHaveBeenCalled();
    expect(child.listenerCount("error")).toBe(0);
    expect(child.stdout.listenerCount("error")).toBe(0);
    expect(child.stderr.listenerCount("error")).toBe(0);
  });

  it("aborts immediately, kills the child, and handles a late process error", async () => {
    const child = new FakeChild();
    let confirmTreeExit!: () => void;
    const processTreeTerminator = vi.fn(() => new Promise<void>((resolve) => { confirmTreeExit = resolve; }));
    const sidecar = new AsrSidecar({ executable, spawn: () => child, processTreeTerminator });
    const controller = new AbortController();
    const pending = sidecar.transcribe(mediaPath, controller.signal);
    const observed = pending.then(
      (value) => ({ status: "resolved" as const, value }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    controller.abort("caller detail");

    let settled = false;
    void observed.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(processTreeTerminator).toHaveBeenCalledWith(child, "abort");
    expect(() => child.emit("error", new Error("pending child path"))).not.toThrow();
    expect(() => child.stdout.emit("error", new Error("pending stdout path"))).not.toThrow();
    expect(() => child.stderr.emit("error", new Error("pending stderr transcript"))).not.toThrow();
    confirmTreeExit();
    await expect(observed).resolves.toMatchObject({ status: "rejected", error: { name: "AbortError" } });
    expect(child.kill).not.toHaveBeenCalled();
    expect(child.listenerCount("error")).toBe(0);
    expect(child.stdout.listenerCount("error")).toBe(0);
    expect(child.stderr.listenerCount("error")).toBe(0);
  });

  it("does not miss an abort that happens while the child is being spawned", async () => {
    const child = new FakeChild();
    const controller = new AbortController();
    const processTreeTerminator = vi.fn(async () => undefined);
    const sidecar = new AsrSidecar({
      executable,
      spawn: () => {
        controller.abort();
        return child;
      },
      processTreeTerminator,
    });

    await expect(sidecar.transcribe(mediaPath, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(processTreeTerminator).toHaveBeenCalledWith(child, "abort");
  });

  it("bounds process-tree exit confirmation before rejecting", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const sidecar = new AsrSidecar({
      executable,
      timeoutMs: 10,
      terminationTimeoutMs: 20,
      spawn: () => child,
      processTreeTerminator: () => new Promise<void>(() => undefined),
    });
    const pending = sidecar.transcribe(mediaPath, new AbortController().signal);
    const observed = pending.then(
      (value) => ({ status: "resolved" as const, value }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    await vi.advanceTimersByTimeAsync(29);
    let settled = false;
    void observed.then(() => { settled = true; });
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(observed).resolves.toMatchObject({ status: "rejected", error: { code: "termination-timeout" } });
  });

  it("rejects nonzero exits, oversized output, and malformed JSON without exposing stderr", async () => {
    const logger = { error: vi.fn() };
    const nonzero = new FakeChild();
    const terminate = async () => undefined;
    const first = new AsrSidecar({ executable, spawn: () => nonzero, logger, processTreeTerminator: terminate }).transcribe(mediaPath, new AbortController().signal);
    nonzero.stderr.end("PRIVATE TRANSCRIPT AND PATH");
    nonzero.emit("exit", 7, null);
    await expect(first).rejects.toMatchObject({ code: "process-failed", message: "Local ASR process failed" });

    const large = new FakeChild();
    const second = new AsrSidecar({ executable, maxOutputBytes: 10, spawn: () => large, logger, processTreeTerminator: terminate }).transcribe(mediaPath, new AbortController().signal);
    large.stdout.write("12345678901");
    await expect(second).rejects.toMatchObject({ code: "output-too-large" });

    const malformed = new FakeChild();
    const third = new AsrSidecar({ executable, spawn: () => malformed, logger, processTreeTerminator: terminate }).transcribe(mediaPath, new AbortController().signal);
    malformed.stdout.end('{"text": 42}');
    malformed.emit("exit", 0, null);
    await expect(third).rejects.toMatchObject({ code: "invalid-output" });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("PRIVATE TRANSCRIPT");
  });

  it("rejects unknown ASR JSON fields instead of silently accepting an expanded schema", async () => {
    const child = new FakeChild();
    const sidecar = new AsrSidecar({ executable, spawn: () => child, processTreeTerminator: async () => undefined });
    const pending = sidecar.transcribe(mediaPath, new AbortController().signal);
    child.stdout.end(JSON.stringify({ text: "识别文本", language: "zh", unexpected: "field" }));
    child.emit("exit", 0, null);
    await expect(pending).rejects.toMatchObject({ code: "invalid-output" });
  });
});
