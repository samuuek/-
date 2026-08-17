import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VisiblePlaybackMediaProvider } from "./visible-playback-media-provider";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

describe("VisiblePlaybackMediaProvider", () => {
  it("records only a visible, currently playing video through the page MediaRecorder", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-visible-audio-")); directories.push(directory);
    const destination = path.join(directory, "audio.webm");
    document.body.innerHTML = "<video></video>";
    const video = document.querySelector("video")!;
    Object.defineProperties(video, {
      paused: { configurable: true, value: false }, ended: { configurable: true, value: false }, readyState: { configurable: true, value: 4 },
      getBoundingClientRect: { configurable: true, value: () => ({ width: 640, height: 360 }) },
      checkVisibility: { configurable: true, value: () => true },
      captureStream: { configurable: true, value: () => ({ getAudioTracks: () => [{}], getTracks: () => [{ stop: vi.fn() }] }) },
    });
    class Recorder {
      static isTypeSupported() { return true; }
      state: RecordingState = "inactive"; mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null; onerror: (() => void) | null = null; onstop: (() => void) | null = null;
      start() { this.state = "recording"; queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(["visible audio"]) }); this.stop(); }); }
      stop() { if (this.state === "inactive") return; this.state = "inactive"; this.onstop?.(); }
    }
    vi.stubGlobal("MediaRecorder", Recorder);
    const page = { evaluate: vi.fn(async (callback: (input: unknown) => unknown, input: unknown) => callback(input)) };
    try {
      await new VisiblePlaybackMediaProvider(page as never, { maxBytes: 64, maxDurationMs: 500 }).acquire({} as never, destination, new AbortController().signal);
      await expect(readFile(destination, "utf8")).resolves.toBe("visible audio");
    } finally { vi.unstubAllGlobals(); document.body.innerHTML = ""; }
  });

  it("writes only a bounded capture returned by a visible normal-playback video", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-visible-audio-")); directories.push(directory);
    const destination = path.join(directory, "audio.webm");
    const page = { evaluate: vi.fn(async () => ({ status: "captured" as const, base64: Buffer.from("audio bytes").toString("base64") })) };
    const provider = new VisiblePlaybackMediaProvider(page as never, { maxBytes: 64, maxDurationMs: 500 });
    await provider.acquire({} as never, destination, new AbortController().signal);
    await expect(readFile(destination, "utf8")).resolves.toBe("audio bytes");
  });

  it("rejects hidden/no-audio playback and oversized capture without writing media", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-visible-audio-")); directories.push(directory);
    const destination = path.join(directory, "audio.webm");
    const hidden = new VisiblePlaybackMediaProvider({ evaluate: vi.fn(async () => ({ status: "unavailable" as const })) } as never);
    await expect(hidden.acquire({} as never, destination, new AbortController().signal)).rejects.toThrow("visible-playback-audio-unavailable");
    const oversized = new VisiblePlaybackMediaProvider({ evaluate: vi.fn(async () => ({ status: "captured" as const, base64: Buffer.alloc(65).toString("base64") })) } as never, { maxBytes: 64 });
    await expect(oversized.acquire({} as never, destination, new AbortController().signal)).rejects.toThrow("audio-capture-too-large");
    await expect(readFile(destination)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("aborts the page recorder and never writes after cancellation", async () => {
    let release!: (value: unknown) => void;
    const page = { evaluate: vi.fn((_: unknown, input: { operation: string }) => input.operation === "capture" ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(undefined)) };
    const provider = new VisiblePlaybackMediaProvider(page as never);
    const controller = new AbortController();
    const pending = provider.acquire({} as never, path.join(tmpdir(), "never-written.webm"), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ operation: "stop" }));
    release({ status: "captured", base64: Buffer.from("late").toString("base64") });
  });
});
