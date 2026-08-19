import { describe, expect, it, vi } from "vitest";
import {
  BrowserPolicy,
  ConnectorPauseError,
  isRetryablePlaywrightNavigationError,
  type BrowserPolicyTimer,
} from "./browser-policy";

function fakeTimer(): BrowserPolicyTimer & { pendingCount(): number; scheduledDelays: number[] } {
  const pending = new Set<ReturnType<typeof setTimeout>>();
  const scheduledDelays: number[] = [];
  return {
    setTimeout(callback, delayMs) {
      scheduledDelays.push(delayMs);
      const handle = setTimeout(() => {
        pending.delete(handle);
        callback();
      }, delayMs);
      pending.add(handle);
      return handle;
    },
    clearTimeout(handle) {
      pending.delete(handle as ReturnType<typeof setTimeout>);
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
    pendingCount: () => pending.size,
    scheduledDelays,
  };
}

describe("BrowserPolicy", () => {
  it.each([
    "page.goto: net::ERR_CONNECTION_RESET at https://www.douyin.com/search",
    "page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.xiaohongshu.com/search_result",
    "page.goto: net::ERR_INTERNET_DISCONNECTED at https://www.douyin.com/search",
  ])("classifies only explicit Playwright network navigation failures as retryable", (message) => {
    expect(isRetryablePlaywrightNavigationError(new Error(message))).toBe(true);
  });

  it.each([
    new Error("page.goto: net::ERR_ABORTED at https://www.douyin.com/login"),
    new Error("page.goto: Timeout 30000ms exceeded"),
    new Error("selector missing"),
    "net::ERR_CONNECTION_RESET",
  ])("does not retry ambiguous or non-network Playwright failures", (error) => {
    expect(isRetryablePlaywrightNavigationError(error)).toBe(false);
  });

  it("waits a randomized inter-page delay within the safe range", async () => {
    vi.useFakeTimers();
    const timer = fakeTimer();
    const minimumDelay = new BrowserPolicy({ random: () => 0, timer });
    const maximumDelay = new BrowserPolicy({ random: () => 0.999999, timer });
    const signal = new AbortController().signal;

    const minimumWait = minimumDelay.waitBeforeNext(signal);
    await vi.advanceTimersByTimeAsync(1_799);
    await expect(Promise.race([minimumWait.then(() => "finished"), Promise.resolve("waiting")])).resolves.toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    await expect(minimumWait).resolves.toBe(1_800);

    const maximumWait = maximumDelay.waitBeforeNext(signal);
    await vi.advanceTimersByTimeAsync(3_499);
    await expect(Promise.race([maximumWait.then(() => "finished"), Promise.resolve("waiting")])).resolves.toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    await expect(maximumWait).resolves.toBe(3_500);
    expect(timer.pendingCount()).toBe(0);
  });

  it("aborts an inter-page wait immediately and removes its timer and listener", async () => {
    vi.useFakeTimers();
    const timer = fakeTimer();
    const controller = new AbortController();
    const removeEventListener = vi.spyOn(controller.signal, "removeEventListener");
    const policy = new BrowserPolicy({ random: () => 0.5, timer });

    const wait = policy.waitBeforeNext(controller.signal);
    expect(timer.pendingCount()).toBe(1);
    controller.abort();

    await expect(wait).rejects.toMatchObject({ name: "AbortError" });
    expect(timer.pendingCount()).toBe(0);
    expect(removeEventListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("stops before scanning past the requested limit", () => {
    const policy = new BrowserPolicy();

    expect(() => policy.assertWithinLimit(2, 3)).not.toThrow();
    expect(() => policy.assertWithinLimit(3, 3)).toThrow(RangeError);
    expect(() => policy.assertWithinLimit(0, 0)).toThrow(RangeError);
  });

  it("retries only network navigation failures with 2, 4, and 8 second backoff", async () => {
    vi.useFakeTimers();
    const timer = fakeTimer();
    const networkError = new Error("network unavailable");
    const policy = new BrowserPolicy({
      timer,
      isRetryableNavigationError: (error) => error === networkError,
    });
    const navigate = vi.fn()
      .mockRejectedValueOnce(networkError)
      .mockRejectedValueOnce(networkError)
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce("loaded");

    const result = policy.navigateWithRetry(navigate, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(result).resolves.toBe("loaded");
    expect(navigate).toHaveBeenCalledTimes(4);
    expect(timer.pendingCount()).toBe(0);
  });

  it("applies an injected absolute deadline to each navigation attempt and consumes late failure", async () => {
    vi.useFakeTimers();
    try {
      const timer = fakeTimer();
      let rejectNavigation!: (error: unknown) => void;
      const pendingNavigation = new Promise<void>((_resolve, reject) => { rejectNavigation = reject; });
      const policy = new BrowserPolicy({ timer, operationTimeoutMs: 75 });
      const completion = policy.navigateWithRetry(() => pendingNavigation, new AbortController().signal);
      const timeoutFailure = expect(completion).rejects.toMatchObject({
        name: "BrowserOperationTimeoutError", code: "navigation-attempt-timeout",
      });

      await vi.advanceTimersByTimeAsync(74);
      expect(timer.pendingCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await timeoutFailure;
      rejectNavigation(new Error("late private navigation failure"));
      await Promise.resolve();
      expect(timer.pendingCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["selector missing", "card parsing failed"])(
    "does not retry an ordinary %s error or schedule a backoff",
    async (message) => {
      vi.useFakeTimers();
      const timer = fakeTimer();
      const policy = new BrowserPolicy({ timer });
      const issue = new Error(message);
      const navigate = vi.fn(async () => {
        throw issue;
      });

      const result = policy.navigateWithRetry(navigate, new AbortController().signal);
      const rejection = result.then(
        () => new Error("navigation unexpectedly succeeded"),
        (error: unknown) => error,
      );
      await vi.runAllTimersAsync();

      await expect(rejection).resolves.toBe(issue);
      expect(navigate).toHaveBeenCalledOnce();
      expect(timer.scheduledDelays).toEqual([15_000]);
    },
  );

  it.each(["login-expired", "verification-required", "unsupported-page"] as const)(
    "does not retry a %s pause",
    async (reason) => {
      vi.useFakeTimers();
      const timer = fakeTimer();
      const policy = new BrowserPolicy({ timer });
      const navigate = vi.fn(async () => {
        throw new ConnectorPauseError(reason);
      });

      await expect(policy.navigateWithRetry(navigate, new AbortController().signal)).rejects.toMatchObject({ reason });
      expect(navigate).toHaveBeenCalledOnce();
      expect(timer.pendingCount()).toBe(0);
    },
  );
});
