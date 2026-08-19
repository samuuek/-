import type { Platform } from "../../src/domain/video";
import { AsrSidecarError, type AsrResult } from "./asr-sidecar";
import { TempMediaLease } from "./temp-media-lease";

export interface TranscriptResult {
  mode: "caption" | "asr" | "metadata-only";
  text: string | null;
  language: string | null;
  warnings: string[];
}

export interface TranscriptSource {
  taskId: string;
  platform: Platform;
  canonicalUrl: string;
  title: string;
  body: string | null;
  visibleCaption: string | null;
  playback: "normal" | "unavailable";
}

interface MediaProvider {
  acquire(video: TranscriptSource, destinationPath: string, signal: AbortSignal): Promise<void>;
}

interface LocalAsr {
  transcribe(mediaPath: string, signal: AbortSignal): Promise<AsrResult>;
}

interface MediaLease {
  readonly path: string;
  dispose(): Promise<void>;
}

interface TranscriptServiceOptions {
  allowLocalAudio: boolean;
  mediaProvider?: MediaProvider;
  asr?: LocalAsr;
  createLease?: (taskId: string) => Promise<MediaLease>;
}

function normalizedVisibleText(value: string | null): string | null {
  const normalized = value?.replace(/\s+/g, " ").trim() ?? "";
  return normalized === "" ? null : normalized;
}

function suitableVisibleBody(value: string | null): string | null {
  const text = normalizedVisibleText(value);
  if (text === null || text.length < 20) return null;
  const withoutHashtags = text.replace(/#[^\s#]+/g, "").replace(/[\s，。！？、,.!?;；:：-]/g, "");
  return withoutHashtags.length >= 12 ? text : null;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Transcript acquisition cancelled", "AbortError");
}

function metadataOnly(warnings: string[]): TranscriptResult {
  return { mode: "metadata-only", text: null, language: null, warnings: [...warnings, "full-transcript-unavailable"] };
}

export class TranscriptService {
  readonly #options: TranscriptServiceOptions;

  constructor(options: TranscriptServiceOptions) {
    this.#options = options;
  }

  async acquire(video: TranscriptSource, signal: AbortSignal): Promise<TranscriptResult> {
    throwIfAborted(signal);
    const caption = normalizedVisibleText(video.visibleCaption);
    if (caption !== null) return { mode: "caption", text: caption, language: null, warnings: [] };

    const body = suitableVisibleBody(video.body);
    if (body !== null) return { mode: "caption", text: body, language: null, warnings: ["visible-body-used"] };

    if (!this.#options.allowLocalAudio) return metadataOnly(["local-audio-not-enabled"]);
    if (video.playback !== "normal") return metadataOnly(["normal-playback-audio-unavailable"]);
    if (this.#options.mediaProvider === undefined || this.#options.asr === undefined) {
      return metadataOnly(["local-asr-unavailable"]);
    }

    const lease = await (this.#options.createLease ?? TempMediaLease.create)(video.taskId);
    let processTreeExitConfirmed = true;
    try {
      throwIfAborted(signal);
      await this.#options.mediaProvider.acquire(video, lease.path, signal);
      throwIfAborted(signal);
      const recognized = await this.#options.asr.transcribe(lease.path, signal);
      throwIfAborted(signal);
      const text = normalizedVisibleText(recognized.text);
      if (text === null) return metadataOnly(["local-asr-unavailable"]);
      return { mode: "asr", text, language: recognized.language, warnings: [] };
    } catch (error) {
      if (error instanceof AsrSidecarError && (
        error.code === "termination-timeout" || error.code === "termination-failed"
      )) {
        processTreeExitConfirmed = false;
        return metadataOnly(["local-asr-process-exit-unconfirmed"]);
      }
      if (signal.aborted || (error as { name?: unknown }).name === "AbortError") {
        throw new DOMException("Transcript acquisition cancelled", "AbortError");
      }
      return metadataOnly(["local-asr-unavailable"]);
    } finally {
      // Defer this lease to next-start cleanup if the OS helper could not
      // confirm that every process using the audio has exited.
      if (processTreeExitConfirmed) await lease.dispose();
    }
  }
}
