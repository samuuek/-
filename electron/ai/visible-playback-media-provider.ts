import { writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import type { TranscriptSource } from "./transcript-service";

interface Options { maxBytes?: number; maxDurationMs?: number }
type CaptureResult = { status: "unavailable" } | { status: "captured"; base64: string };

function positive(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

export class VisiblePlaybackMediaProvider {
  readonly #page: Pick<Page, "evaluate">;
  readonly #maxBytes: number;
  readonly #maxDurationMs: number;
  constructor(page: Pick<Page, "evaluate">, options: Options = {}) {
    this.#page = page; this.#maxBytes = positive(options.maxBytes, 8 * 1024 * 1024); this.#maxDurationMs = positive(options.maxDurationMs, 8_000);
  }

  async acquire(_video: TranscriptSource, destinationPath: string, signal: AbortSignal): Promise<void> {
    if (!path.isAbsolute(destinationPath)) throw new Error("unsafe-media-destination");
    if (signal.aborted) throw new DOMException("Visible playback capture cancelled", "AbortError");
    const captureId = randomUUID();
    const capture = this.#page.evaluate(async (input): Promise<CaptureResult> => {
      const state = window as unknown as { __radarAudioCaptures?: Map<string, () => void> };
      state.__radarAudioCaptures ??= new Map();
      if (input.operation === "stop") { state.__radarAudioCaptures.get(input.captureId)?.(); return { status: "unavailable" }; }
      const isVisible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        for (let current: Element | null = element; current !== null; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
        }
        return typeof (element as Element & { checkVisibility?: () => boolean }).checkVisibility !== "function"
          || (element as Element & { checkVisibility: () => boolean }).checkVisibility();
      };
      const video = [...document.querySelectorAll("video")].find(isVisible) as (HTMLVideoElement & { captureStream?: () => MediaStream }) | undefined;
      if (video === undefined || video.paused || video.ended || video.readyState < 2 || typeof video.captureStream !== "function" || typeof MediaRecorder === "undefined") return { status: "unavailable" };
      const stream = video.captureStream();
      if (stream.getAudioTracks().length === 0) { stream.getTracks().forEach((track) => track.stop()); return { status: "unavailable" }; }
      const recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported("audio/webm") ? { mimeType: "audio/webm" } : undefined);
      const chunks: Blob[] = []; let bytes = 0;
      return new Promise<CaptureResult>((resolve) => {
        let settled = false;
        const finish = (result: CaptureResult) => { if (settled) return; settled = true; state.__radarAudioCaptures!.delete(input.captureId); stream.getTracks().forEach((track) => track.stop()); resolve(result); };
        const stop = () => { if (recorder.state !== "inactive") recorder.stop(); else finish({ status: "unavailable" }); };
        state.__radarAudioCaptures!.set(input.captureId, stop);
        recorder.ondataavailable = (event) => { bytes += event.data.size; if (bytes > input.maxBytes) { chunks.length = 0; stop(); } else if (event.data.size > 0) chunks.push(event.data); };
        recorder.onerror = () => finish({ status: "unavailable" });
        recorder.onstop = () => {
          if (bytes === 0 || bytes > input.maxBytes) { finish({ status: "unavailable" }); return; }
          const reader = new FileReader(); reader.onerror = () => finish({ status: "unavailable" });
          reader.onload = () => finish({ status: "captured", base64: String(reader.result).split(",", 2)[1] ?? "" });
          reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
        };
        recorder.start(250); setTimeout(stop, input.maxDurationMs);
      });
    }, { operation: "capture", captureId, maxBytes: this.#maxBytes, maxDurationMs: this.#maxDurationMs });
    let rejectAbort!: (error: DOMException) => void;
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
    const onAbort = () => {
      void this.#page.evaluate((input) => {
        const state = window as unknown as { __radarAudioCaptures?: Map<string, () => void> };
        if (input.operation === "stop") state.__radarAudioCaptures?.get(input.captureId)?.();
      }, { operation: "stop", captureId }).catch(() => undefined);
      rejectAbort(new DOMException("Visible playback capture cancelled", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    let result: CaptureResult;
    try { result = await Promise.race([capture, aborted]); } finally { signal.removeEventListener("abort", onAbort); }
    if (result.status !== "captured" || result.base64 === "") throw new Error("visible-playback-audio-unavailable");
    if (result.base64.length > Math.ceil(this.#maxBytes / 3) * 4 + 4) throw new Error("audio-capture-too-large");
    const bytes = Buffer.from(result.base64, "base64");
    if (bytes.byteLength === 0 || bytes.byteLength > this.#maxBytes) throw new Error("audio-capture-too-large");
    await writeFile(destinationPath, bytes);
  }
}
