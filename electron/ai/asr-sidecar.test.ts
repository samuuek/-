import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AsrSidecar, AsrSidecarError } from "./asr-sidecar";

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);
}

const executable = path.resolve("test-bin", "radar-asr.exe");
const mediaPath = path.resolve("test-media", "audio.wav");

afterEach(() => vi.useRealTimers());

describe("AsrSidecar", () => {
  it("uses a direct no-shell process invocation and parses the allowlisted JSON result", async () => {
    const child = new FakeChild();
    const spawn = vi.fn(() => child);
    const sidecar = new AsrSidecar({ executable, spawn });
    const pending = sidecar.transcribe(mediaPath, new AbortController().signal);
    child.stdout.end(JSON.stringify({ text: "识别出的文本", language: "zh", ignored: "secret" }));
    child.emit("exit", 0, null);

    await expect(pending).resolves.toEqual({ text: "识别出的文本", language: "zh" });
    expect(spawn).toHaveBeenCalledWith(executable, ["--input", mediaPath, "--format", "json"], expect.objectContaining({ shell: false, windowsHide: true }));
  });

  it("rejects a relative executable or media path before spawning", async () => {
    expect(() => new AsrSidecar({ executable: "relative.exe", spawn: vi.fn() })).toThrow(AsrSidecarError);
    const spawn = vi.fn();
    const sidecar = new AsrSidecar({ executable, spawn });
    await expect(sidecar.transcribe("relative.wav", new AbortController().signal)).rejects.toBeInstanceOf(AsrSidecarError);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("has an absolute timeout and kills the child", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const sidecar = new AsrSidecar({ executable, timeoutMs: 50, spawn: () => child });
    const pending = sidecar.transcribe(mediaPath, new AbortController().signal);
    const expectation = expect(pending).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(50);
    await expectation;
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it("aborts immediately, kills the child, and handles a late process error", async () => {
    const child = new FakeChild();
    const sidecar = new AsrSidecar({ executable, spawn: () => child });
    const controller = new AbortController();
    const pending = sidecar.transcribe(mediaPath, controller.signal);
    controller.abort("caller detail");

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(child.kill).toHaveBeenCalledOnce();
    child.emit("error", new Error("late sensitive path"));
  });

  it("rejects nonzero exits, oversized output, and malformed JSON without exposing stderr", async () => {
    const logger = { error: vi.fn() };
    const nonzero = new FakeChild();
    const first = new AsrSidecar({ executable, spawn: () => nonzero, logger }).transcribe(mediaPath, new AbortController().signal);
    nonzero.stderr.end("PRIVATE TRANSCRIPT AND PATH");
    nonzero.emit("exit", 7, null);
    await expect(first).rejects.toMatchObject({ code: "process-failed", message: "Local ASR process failed" });

    const large = new FakeChild();
    const second = new AsrSidecar({ executable, maxOutputBytes: 10, spawn: () => large, logger }).transcribe(mediaPath, new AbortController().signal);
    large.stdout.write("12345678901");
    await expect(second).rejects.toMatchObject({ code: "output-too-large" });

    const malformed = new FakeChild();
    const third = new AsrSidecar({ executable, spawn: () => malformed, logger }).transcribe(mediaPath, new AbortController().signal);
    malformed.stdout.end('{"text": 42}');
    malformed.emit("exit", 0, null);
    await expect(third).rejects.toMatchObject({ code: "invalid-output" });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("PRIVATE TRANSCRIPT");
  });
});
