import { spawn as nodeSpawn } from "node:child_process";
import type { Readable } from "node:stream";
import path from "node:path";
import { z } from "zod";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

interface SpawnChild {
  stdout: Readable;
  stderr: Readable;
  kill(): boolean;
  on(event: "error", listener: (error: Error) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

interface DirectSpawnOptions {
  shell: false;
  windowsHide: true;
  stdio: ["ignore", "pipe", "pipe"];
}

type Spawn = (command: string, args: readonly string[], options: DirectSpawnOptions) => SpawnChild;

interface AsrSidecarOptions {
  executable: string;
  spawn?: Spawn;
  timeoutMs?: number;
  maxOutputBytes?: number;
  logger?: Pick<Console, "error">;
}

export interface AsrResult {
  text: string;
  language: string | null;
}

export type AsrSidecarErrorCode = "unsafe-path" | "spawn-failed" | "timeout" | "process-failed" | "output-too-large" | "invalid-output";

export class AsrSidecarError extends Error {
  readonly name = "AsrSidecarError";

  constructor(readonly code: AsrSidecarErrorCode, message: string = code) {
    super(message);
  }
}

const outputSchema = z.object({
  text: z.string().trim().min(1).max(1_000_000),
  language: z.string().trim().min(1).max(50).nullable(),
}).passthrough();

function abortError(): DOMException {
  return new DOMException("Local ASR cancelled", "AbortError");
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

export class AsrSidecar {
  readonly #executable: string;
  readonly #spawn: Spawn;
  readonly #timeoutMs: number;
  readonly #maxOutputBytes: number;
  readonly #logger: Pick<Console, "error">;

  constructor(options: AsrSidecarOptions) {
    if (!path.isAbsolute(options.executable)) throw new AsrSidecarError("unsafe-path");
    this.#executable = path.resolve(options.executable);
    this.#spawn = options.spawn ?? ((command, args, spawnOptions) => nodeSpawn(command, args, spawnOptions));
    this.#timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS);
    this.#maxOutputBytes = positiveInteger(options.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES);
    this.#logger = options.logger ?? { error: () => undefined };
  }

  transcribe(mediaPath: string, signal: AbortSignal): Promise<AsrResult> {
    if (!path.isAbsolute(mediaPath)) return Promise.reject(new AsrSidecarError("unsafe-path"));
    if (signal.aborted) return Promise.reject(abortError());
    let child: SpawnChild;
    try {
      child = this.#spawn(this.#executable, ["--input", path.resolve(mediaPath), "--format", "json"], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      return Promise.reject(new AsrSidecarError("spawn-failed", "Local ASR process could not start"));
    }

    return new Promise<AsrResult>((resolve, reject) => {
      const output: Buffer[] = [];
      let outputBytes = 0;
      let settled = false;
      const consumeLateError = () => undefined;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        child.stdout.removeListener("data", onData);
        child.removeListener("exit", onExit);
        child.removeListener("error", onError);
        child.on("error", consumeLateError);
      };
      const settle = (callback: () => void, kill = false) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (kill) {
          try { child.kill(); } catch { /* the timeout/abort result remains authoritative */ }
        }
        callback();
      };
      const onAbort = () => settle(() => reject(abortError()), true);
      const onError = () => {
        this.#logger.error("local-asr-process-error");
        settle(() => reject(new AsrSidecarError("spawn-failed", "Local ASR process could not start")), true);
      };
      const onData = (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        outputBytes += buffer.byteLength;
        if (outputBytes > this.#maxOutputBytes) {
          settle(() => reject(new AsrSidecarError("output-too-large", "Local ASR output exceeded its limit")), true);
          return;
        }
        output.push(buffer);
      };
      const onExit = (code: number | null) => {
        if (code !== 0) {
          this.#logger.error("local-asr-process-failed", { exitCode: code });
          settle(() => reject(new AsrSidecarError("process-failed", "Local ASR process failed")));
          return;
        }
        let raw: unknown;
        try { raw = JSON.parse(Buffer.concat(output).toString("utf8")); } catch { raw = undefined; }
        const parsed = outputSchema.safeParse(raw);
        if (!parsed.success) {
          settle(() => reject(new AsrSidecarError("invalid-output", "Local ASR returned invalid output")));
          return;
        }
        settle(() => resolve({ text: parsed.data.text, language: parsed.data.language }));
      };
      const timer = setTimeout(
        () => settle(() => reject(new AsrSidecarError("timeout", "Local ASR timed out")), true),
        this.#timeoutMs,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", onData);
      // stderr is deliberately drained and discarded so no sensitive content is retained or logged.
      child.stderr.resume();
      child.once("error", onError);
      child.once("exit", onExit);
    });
  }
}
