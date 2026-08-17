import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import type { StructuredLogger } from "../logging/redacting-logger";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_TERMINATION_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface ManagedAsrChildProcess {
  readonly pid?: number;
  stdout: Readable;
  stderr: Readable;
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

type Spawn = (command: string, args: readonly string[], options: DirectSpawnOptions) => ManagedAsrChildProcess;
export type ProcessTreeTerminationReason = "timeout" | "abort" | "output-too-large" | "stream-error";

/**
 * A Windows implementation must bind the child to an OS Job Object (or an
 * equivalent narrow helper). Its promise resolves only after the whole job,
 * including descendants, has exited. Shell commands and broad process scans
 * are not valid implementations of this contract.
 */
export type ProcessTreeTerminator = (child: ManagedAsrChildProcess, reason: ProcessTreeTerminationReason) => Promise<void>;

interface AsrSidecarOptions {
  executable: string;
  modelPath?: string;
  spawn?: Spawn;
  processTreeTerminator: ProcessTreeTerminator;
  timeoutMs?: number;
  terminationTimeoutMs?: number;
  maxOutputBytes?: number;
  logger?: Pick<StructuredLogger, "error">;
}

export interface AsrResult {
  text: string;
  language: string | null;
}

export type AsrSidecarErrorCode =
  | "unsafe-path"
  | "spawn-failed"
  | "timeout"
  | "termination-timeout"
  | "termination-failed"
  | "process-failed"
  | "output-too-large"
  | "stream-error"
  | "invalid-output";

export class AsrSidecarError extends Error {
  readonly name = "AsrSidecarError";

  constructor(readonly code: AsrSidecarErrorCode, message: string = code) {
    super(message);
  }
}

const outputSchema = z.object({
  text: z.string().trim().min(1).max(1_000_000),
  language: z.string().trim().min(1).max(50).nullable(),
}).strict();

function abortError(): DOMException {
  return new DOMException("Local ASR cancelled", "AbortError");
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

export class AsrSidecar {
  readonly #executable: string;
  readonly #spawn: Spawn;
  readonly #modelPath: string | null;
  readonly #processTreeTerminator: ProcessTreeTerminator;
  readonly #timeoutMs: number;
  readonly #terminationTimeoutMs: number;
  readonly #maxOutputBytes: number;
  readonly #logger: Pick<StructuredLogger, "error">;

  constructor(options: AsrSidecarOptions) {
    if (!path.isAbsolute(options.executable)) throw new AsrSidecarError("unsafe-path");
    if (options.modelPath !== undefined && !path.isAbsolute(options.modelPath)) throw new AsrSidecarError("unsafe-path");
    this.#executable = path.resolve(options.executable);
    this.#modelPath = options.modelPath === undefined ? null : path.resolve(options.modelPath);
    this.#spawn = options.spawn ?? ((command, args, spawnOptions) => nodeSpawn(command, args, spawnOptions));
    this.#processTreeTerminator = options.processTreeTerminator;
    this.#timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS);
    this.#terminationTimeoutMs = positiveInteger(options.terminationTimeoutMs, DEFAULT_TERMINATION_TIMEOUT_MS);
    this.#maxOutputBytes = positiveInteger(options.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES);
    this.#logger = options.logger ?? { error: () => undefined };
  }

  transcribe(mediaPath: string, signal: AbortSignal): Promise<AsrResult> {
    if (!path.isAbsolute(mediaPath)) return Promise.reject(new AsrSidecarError("unsafe-path"));
    if (signal.aborted) return Promise.reject(abortError());
    let child: ManagedAsrChildProcess;
    try {
      const args = ["--input", path.resolve(mediaPath), ...(this.#modelPath === null ? [] : ["--model", this.#modelPath]), "--format", "json"];
      child = this.#spawn(this.#executable, args, {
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
      let state: "active" | "terminating" | "settled" = "active";
      let terminationTimer: ReturnType<typeof setTimeout> | null = null;
      const consumeTerminationError = () => undefined;
      const attachTerminationErrorSinks = () => {
        child.on("error", consumeTerminationError);
        child.stdout.on("error", consumeTerminationError);
        child.stderr.on("error", consumeTerminationError);
      };
      const detachTerminationErrorSinks = () => {
        child.removeListener("error", consumeTerminationError);
        child.stdout.removeListener("error", consumeTerminationError);
        child.stderr.removeListener("error", consumeTerminationError);
      };
      const detachActiveListeners = () => {
        clearTimeout(operationTimer);
        signal.removeEventListener("abort", onAbort);
        child.stdout.removeListener("data", onData);
        child.stdout.removeListener("error", onStreamError);
        child.stderr.removeListener("error", onStreamError);
        child.removeListener("exit", onExit);
        child.removeListener("error", onProcessError);
      };
      const settle = (callback: () => void) => {
        if (state === "settled") return;
        state = "settled";
        detachActiveListeners();
        detachTerminationErrorSinks();
        if (terminationTimer !== null) clearTimeout(terminationTimer);
        callback();
      };
      const terminate = (
        reason: ProcessTreeTerminationReason,
        finalError: Error,
      ) => {
        if (state !== "active") return;
        state = "terminating";
        detachActiveListeners();
        // Install sinks synchronously in the same turn that removes the active
        // listeners; the managed tree may emit errors until exit is confirmed.
        attachTerminationErrorSinks();
        const termination = Promise.resolve().then(() => this.#processTreeTerminator(child, reason));
        terminationTimer = setTimeout(() => {
          settle(() => reject(new AsrSidecarError(
            "termination-timeout",
            "Local ASR process tree did not confirm exit before its deadline",
          )));
        }, this.#terminationTimeoutMs);
        void termination.then(
          () => settle(() => reject(finalError)),
          () => settle(() => reject(new AsrSidecarError(
            "termination-failed",
            "Local ASR process tree termination failed",
          ))),
        );
      };
      const onAbort = () => terminate("abort", abortError());
      const onProcessError = () => {
        this.#logger.error("local-asr-process-error");
        terminate("stream-error", new AsrSidecarError("spawn-failed", "Local ASR process could not start"));
      };
      const onStreamError = () => {
        this.#logger.error("local-asr-stream-error");
        terminate("stream-error", new AsrSidecarError("stream-error", "Local ASR stream failed"));
      };
      const onData = (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        outputBytes += buffer.byteLength;
        if (outputBytes > this.#maxOutputBytes) {
          terminate("output-too-large", new AsrSidecarError("output-too-large", "Local ASR output exceeded its limit"));
          return;
        }
        output.push(buffer);
      };
      const onExit = (code: number | null) => {
        if (state !== "active") return;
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
      const operationTimer = setTimeout(
        () => terminate("timeout", new AsrSidecarError("timeout", "Local ASR timed out")),
        this.#timeoutMs,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", onData);
      child.stdout.on("error", onStreamError);
      child.stderr.on("error", onStreamError);
      // stderr is deliberately drained and discarded so sensitive content is never retained or logged.
      child.stderr.resume();
      child.once("error", onProcessError);
      child.once("exit", onExit);
      // Close the race between the pre-spawn abort check and listener installation.
      if (signal.aborted) onAbort();
    });
  }
}
