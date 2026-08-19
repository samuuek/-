import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { quitElectronApp } from "../e2e/electron-quit";

class FakeChildProcess extends EventEmitter {
  exitCode: number | null = null;
  killed = false;
  readonly pid = 4242;
  readonly kill = vi.fn(() => {
    this.killed = true;
    this.exitCode = 0;
    this.emit("exit", 0);
    return true;
  });
}

describe("quitElectronApp", () => {
  afterEach(() => vi.useRealTimers());

  it("lets its own spawned Electron child exit gracefully", async () => {
    const child = new FakeChildProcess();
    const app = {
      process: () => child,
      evaluate: vi.fn(async () => {
        child.exitCode = 0;
        child.emit("exit", 0);
      }),
    };

    await quitElectronApp(app, { gracefulTimeoutMs: 50, forcedTimeoutMs: 20 });

    expect(app.evaluate).toHaveBeenCalledOnce();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("bounds graceful quit and kills only the child returned by this Electron app", async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess();
    const app = {
      process: () => child,
      evaluate: vi.fn(async () => undefined),
    };

    const quitting = quitElectronApp(app, { gracefulTimeoutMs: 50, forcedTimeoutMs: 20 });
    await vi.advanceTimersByTimeAsync(49);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await quitting;

    expect(child.kill).toHaveBeenCalledOnce();
    expect(child.pid).toBe(4242);
  });
});
