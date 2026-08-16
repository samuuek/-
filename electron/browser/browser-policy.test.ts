import { describe, expect, it, vi } from "vitest";
import {
  BrowserPolicy,
  ConnectorPauseError,
  type BrowserPolicyTimer,
} from "./browser-policy";

function fakeTimer(): BrowserPolicyTimer & { pendingCount(): number } {
  const pending = new Set<ReturnType<typeof setTimeout>>();
  return {
    setTimeout(callback, delayMs) {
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
  };
}

describe("BrowserPolicy", () => {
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
    const policy = new BrowserPolicy({ timer });
    const navigate = vi.fn()
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValueOnce("loaded");

    const result = policy.navigateWithRetry(navigate, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(result).resolves.toBe("loaded");
    expect(navigate).toHaveBeenCalledTimes(4);
    expect(timer.pendingCount()).toBe(0);
  });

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
