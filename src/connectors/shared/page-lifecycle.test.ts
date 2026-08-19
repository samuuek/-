import { describe, expect, it, vi } from "vitest";
import {
  awaitConnectorAbortable,
  closeConnectorPage,
  ConnectorPageCleanupError,
  openConnectorPage,
} from "./page-lifecycle";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
}

describe("connector page lifecycle", () => {
  it("aborts a pending dependency immediately, removes its listener, and handles a late rejection", async () => {
    const controller = new AbortController();
    const pending = deferred<string>();
    const removeEventListener = vi.spyOn(controller.signal, "removeEventListener");
    const completion = awaitConnectorAbortable(() => pending.promise, controller.signal);

    controller.abort();

    await expect(completion).rejects.toMatchObject({ name: "AbortError" });
    pending.reject(new Error("late dependency rejection"));
    await flushMicrotasks();
    expect(removeEventListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("handles a late rejection assimilated through an async dependency wrapper", async () => {
    const controller = new AbortController();
    const pending = deferred<string>();
    const completion = awaitConnectorAbortable(async () => pending.promise, controller.signal);

    controller.abort();
    await expect(completion).rejects.toMatchObject({ name: "AbortError" });
    pending.reject(new Error("late wrapped dependency rejection"));

    await flushMicrotasks();
  });

  it("closes a page that arrives after newPage was aborted", async () => {
    const controller = new AbortController();
    const pendingPage = deferred<{ close(): Promise<void> }>();
    const close = vi.fn(async () => undefined);
    const completion = openConnectorPage(() => pendingPage.promise, controller.signal, { cleanupTimeoutMs: 100 });

    controller.abort();
    await expect(completion).rejects.toMatchObject({ name: "AbortError" });
    pendingPage.resolve({ close });
    await flushMicrotasks();

    expect(close).toHaveBeenCalledOnce();
  });

  it("handles a late newPage rejection after abort without an unhandled rejection", async () => {
    const controller = new AbortController();
    const pendingPage = deferred<{ close(): Promise<void> }>();
    const completion = openConnectorPage(() => pendingPage.promise, controller.signal);

    controller.abort();
    await expect(completion).rejects.toMatchObject({ name: "AbortError" });
    pendingPage.reject(new Error("late newPage rejection"));

    await flushMicrotasks();
  });

  it("times out newPage at an injected absolute deadline and boundedly closes a late page", async () => {
    vi.useFakeTimers();
    try {
      const pendingPage = deferred<{ close(): Promise<void> }>();
      const close = vi.fn(() => new Promise<void>(() => undefined));
      const completion = openConnectorPage(
        () => pendingPage.promise,
        new AbortController().signal,
        { operationTimeoutMs: 50, cleanupTimeoutMs: 25 },
      );
      const timeoutFailure = expect(completion).rejects.toMatchObject({
        name: "ConnectorPageOperationError", code: "page-open-timeout",
      });

      await vi.advanceTimersByTimeAsync(49);
      expect(close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await timeoutFailure;
      pendingPage.resolve({ close });
      await flushMicrotasks();

      expect(close).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(25);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out every pending connector operation and consumes its late rejection", async () => {
    vi.useFakeTimers();
    try {
      const pending = deferred<string>();
      const completion = awaitConnectorAbortable(
        () => pending.promise,
        new AbortController().signal,
        { timeoutMs: 40 },
      );
      const timeoutFailure = expect(completion).rejects.toMatchObject({
        name: "ConnectorPageOperationError", code: "page-operation-timeout",
      });

      await vi.advanceTimersByTimeAsync(40);
      await timeoutFailure;
      pending.reject(new Error("late private dependency failure"));
      await flushMicrotasks();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a stuck page close and clears its timeout after a normal close", async () => {
    vi.useFakeTimers();
    try {
      const stuckClose = deferred<void>();
      const stuckCompletion = closeConnectorPage({ close: () => stuckClose.promise }, { timeoutMs: 100 });
      const timeoutFailure = expect(stuckCompletion).rejects.toMatchObject({
        name: "ConnectorPageCleanupError",
        code: "page-close-timeout",
      });

      await vi.advanceTimersByTimeAsync(99);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await timeoutFailure;
      stuckClose.reject(new Error("late close rejection"));
      await flushMicrotasks();

      await expect(closeConnectorPage({ close: async () => undefined }, { timeoutMs: 100 })).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("wraps an immediate close failure in a fixed cleanup error", async () => {
    const failure = closeConnectorPage({
      close: async () => { throw new Error("private page detail"); },
    });

    await expect(failure).rejects.toEqual(expect.objectContaining<Partial<ConnectorPageCleanupError>>({
      name: "ConnectorPageCleanupError",
      code: "page-close-failed",
      message: "page-close-failed",
    }));
  });
});
