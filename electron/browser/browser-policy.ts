export const MINIMUM_INTER_PAGE_DELAY_MS = 1_800;
export const MAXIMUM_INTER_PAGE_DELAY_MS = 3_500;
export const NAVIGATION_RETRY_DELAYS_MS = [2_000, 4_000, 8_000] as const;

export type ConnectorPauseReason = "login-expired" | "verification-required" | "unsupported-page";

export interface ConnectorPauseMetadata {
  platform: Platform;
  diagnostic: SearchDiagnosticCode;
  pageUrl: string | null;
}

export class ConnectorPauseError extends Error {
  readonly name = "ConnectorPauseError";

  constructor(
    readonly reason: ConnectorPauseReason,
    readonly metadata?: ConnectorPauseMetadata,
  ) {
    super(reason);
  }
}

export interface BrowserPolicyTimer {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type NavigationErrorClassifier = (error: unknown) => boolean;

const RETRYABLE_PLAYWRIGHT_NETWORK_ERRORS = new Set([
  "ERR_ADDRESS_UNREACHABLE",
  "ERR_CONNECTION_CLOSED",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_NETWORK_CHANGED",
  "ERR_TIMED_OUT",
]);

export function isRetryablePlaywrightNavigationError(error: unknown): boolean {
  if (!(error instanceof Error) || !error.message.startsWith("page.goto:")) return false;
  const code = error.message.match(/net::(ERR_[A-Z_]+)/)?.[1];
  return code !== undefined && RETRYABLE_PLAYWRIGHT_NETWORK_ERRORS.has(code);
}

export interface BrowserPolicyOptions {
  random?: () => number;
  timer?: BrowserPolicyTimer;
  isRetryableNavigationError?: NavigationErrorClassifier;
  operationTimeoutMs?: number;
}

export class BrowserOperationTimeoutError extends Error {
  readonly name = "BrowserOperationTimeoutError";

  constructor(readonly code: "navigation-attempt-timeout") {
    super(code);
  }
}

const DEFAULT_BROWSER_OPERATION_TIMEOUT_MS = 15_000;

const systemTimer: BrowserPolicyTimer = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function abortError(): Error {
  const error = new Error("Browser collection aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export class BrowserPolicy {
  private readonly random: () => number;
  private readonly timer: BrowserPolicyTimer;
  private readonly isRetryableNavigationError: NavigationErrorClassifier;
  private readonly operationTimeoutMs: number;

  constructor(options: BrowserPolicyOptions = {}) {
    this.random = options.random ?? Math.random;
    this.timer = options.timer ?? systemTimer;
    this.isRetryableNavigationError = options.isRetryableNavigationError ?? (() => false);
    this.operationTimeoutMs = Number.isSafeInteger(options.operationTimeoutMs)
      && options.operationTimeoutMs !== undefined
      && options.operationTimeoutMs >= 0
      ? options.operationTimeoutMs
      : DEFAULT_BROWSER_OPERATION_TIMEOUT_MS;
  }

  async waitBeforeNext(signal: AbortSignal): Promise<number> {
    const delayMs = this.interPageDelay();
    await this.wait(delayMs, signal);
    return delayMs;
  }

  assertWithinLimit(scanned: number, limit: number): void {
    if (!Number.isSafeInteger(scanned) || scanned < 0) {
      throw new RangeError("Scanned result count must be a non-negative safe integer");
    }
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError("Requested result limit must be a non-negative safe integer");
    }
    if (scanned >= limit) {
      throw new RangeError("Requested result limit reached");
    }
  }

  async navigateWithRetry<T>(
    navigate: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      throwIfAborted(signal);
      try {
        return await this.awaitWithAbort(Promise.resolve().then(() => navigate(signal)), signal);
      } catch (error) {
        if (
          error instanceof ConnectorPauseError
          || isAbortError(error)
          || signal.aborted
          || !this.isRetryableNavigationError(error)
        ) {
          throw error;
        }
        const retryDelayMs = NAVIGATION_RETRY_DELAYS_MS[attempt];
        if (retryDelayMs === undefined) throw error;
        await this.wait(retryDelayMs, signal);
      }
    }
  }

  private interPageDelay(): number {
    const boundedRandom = Math.min(0.9999999999999999, Math.max(0, this.random()));
    return MINIMUM_INTER_PAGE_DELAY_MS
      + Math.floor(boundedRandom * (MAXIMUM_INTER_PAGE_DELAY_MS - MINIMUM_INTER_PAGE_DELAY_MS + 1));
  }

  private wait(delayMs: number, signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    return new Promise<void>((resolve, reject) => {
      let completed = false;
      let handle: unknown;
      const onAbort = () => complete(() => reject(abortError()));
      const complete = (settle: () => void) => {
        if (completed) return;
        completed = true;
        this.timer.clearTimeout(handle);
        signal.removeEventListener("abort", onAbort);
        settle();
      };
      handle = this.timer.setTimeout(() => complete(resolve), delayMs);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private awaitWithAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
    throwIfAborted(signal);
    return new Promise<T>((resolve, reject) => {
      let completed = false;
      let timeoutHandle: unknown;
      const onAbort = () => complete(() => reject(abortError()));
      const complete = (settle: () => void) => {
        if (completed) return;
        completed = true;
        this.timer.clearTimeout(timeoutHandle);
        signal.removeEventListener("abort", onAbort);
        settle();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      timeoutHandle = this.timer.setTimeout(
        () => complete(() => reject(new BrowserOperationTimeoutError("navigation-attempt-timeout"))),
        this.operationTimeoutMs,
      );
      void operation.then(
        (result) => complete(() => resolve(result)),
        (error: unknown) => complete(() => reject(error)),
      );
    });
  }
}
import type { Platform } from "../../src/domain/video";
import type { SearchDiagnosticCode } from "../../src/connectors/platform-connector";
