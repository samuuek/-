const DEFAULT_PAGE_CLOSE_TIMEOUT_MS = 2_000;
const DEFAULT_PAGE_OPERATION_TIMEOUT_MS = 15_000;

interface ClosableConnectorPage {
  close(): Promise<void>;
}

interface CloseConnectorPageOptions {
  timeoutMs?: number;
}

interface OpenConnectorPageOptions {
  cleanupTimeoutMs?: number;
  operationTimeoutMs?: number;
}

interface ConnectorOperationOptions {
  timeoutMs?: number;
}

export type ConnectorPageCleanupCode = "page-close-failed" | "page-close-timeout";

export class ConnectorPageCleanupError extends Error {
  readonly name = "ConnectorPageCleanupError";

  constructor(readonly code: ConnectorPageCleanupCode) {
    super(code);
  }
}

export type ConnectorPageOperationCode = "page-operation-timeout" | "page-open-timeout";

export class ConnectorPageOperationError extends Error {
  readonly name = "ConnectorPageOperationError";

  constructor(readonly code: ConnectorPageOperationCode) {
    super(code);
  }
}

function connectorAbortError(): Error {
  const error = new Error("Connector operation aborted");
  error.name = "AbortError";
  return error;
}

export function throwIfConnectorAborted(signal: AbortSignal): void {
  if (signal.aborted) throw connectorAbortError();
}

export function awaitConnectorAbortable<T>(
  operation: () => PromiseLike<T>,
  signal: AbortSignal,
  options: ConnectorOperationOptions = {},
): Promise<T> {
  throwIfConnectorAborted(signal);
  const timeoutMs = closeTimeoutMs(options.timeoutMs ?? DEFAULT_PAGE_OPERATION_TIMEOUT_MS);
  return new Promise<T>((resolve, reject) => {
    let completed = false;
    const complete = (settle: () => void) => {
      if (completed) return;
      completed = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = () => complete(() => reject(connectorAbortError()));
    const timeout = setTimeout(
      () => complete(() => reject(new ConnectorPageOperationError("page-operation-timeout"))),
      timeoutMs,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    let pending: PromiseLike<T>;
    try {
      pending = operation();
    } catch (error) {
      complete(() => reject(error));
      return;
    }
    void Promise.resolve(pending).then(
      (value) => complete(() => resolve(value)),
      (error: unknown) => complete(() => reject(error)),
    );
  });
}

function closeTimeoutMs(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined && value >= 0
    ? value
    : DEFAULT_PAGE_CLOSE_TIMEOUT_MS;
}

export function closeConnectorPage(
  page: ClosableConnectorPage,
  options: CloseConnectorPageOptions = {},
): Promise<void> {
  const timeoutMs = closeTimeoutMs(options.timeoutMs);
  const closeOperation = Promise.resolve().then(() => page.close());
  return new Promise<void>((resolve, reject) => {
    let completed = false;
    const complete = (settle: () => void) => {
      if (completed) return;
      completed = true;
      clearTimeout(timeout);
      settle();
    };
    const timeout = setTimeout(
      () => complete(() => reject(new ConnectorPageCleanupError("page-close-timeout"))),
      timeoutMs,
    );
    void closeOperation.then(
      () => complete(resolve),
      () => complete(() => reject(new ConnectorPageCleanupError("page-close-failed"))),
    );
  });
}

export function openConnectorPage<T extends ClosableConnectorPage>(
  createPage: () => PromiseLike<T>,
  signal: AbortSignal,
  options: OpenConnectorPageOptions = {},
): Promise<T> {
  throwIfConnectorAborted(signal);
  const pendingPage = Promise.resolve().then(createPage);
  const operationTimeoutMs = closeTimeoutMs(options.operationTimeoutMs ?? DEFAULT_PAGE_OPERATION_TIMEOUT_MS);
  return new Promise<T>((resolve, reject) => {
    let completed = false;
    let abandoned = false;
    const complete = (settle: () => void) => {
      if (completed) return;
      completed = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = () => {
      abandoned = true;
      complete(() => reject(connectorAbortError()));
    };
    const timeout = setTimeout(() => {
      abandoned = true;
      complete(() => reject(new ConnectorPageOperationError("page-open-timeout")));
    }, operationTimeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    void pendingPage.then(
      (page) => {
        if (abandoned || signal.aborted) {
          void closeConnectorPage(page, { timeoutMs: options.cleanupTimeoutMs }).catch(() => undefined);
          return;
        }
        complete(() => resolve(page));
      },
      (error: unknown) => {
        if (!abandoned) complete(() => reject(error));
      },
    );
  });
}
