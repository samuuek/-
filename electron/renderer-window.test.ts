import { afterEach, describe, expect, it, vi } from "vitest";

import { createRendererWindowLifecycle, loadRendererWindow } from "./renderer-window";

afterEach(() => { vi.useRealTimers(); });

function createWindow(options: { probes: Array<boolean | Error>; destroyed?: boolean }) {
  const probes = [...options.probes];
  const show = vi.fn();
  const hide = vi.fn();
  const reload = vi.fn();
  const executeJavaScript = vi.fn(async () => {
    const next = probes.shift() ?? false;
    if (next instanceof Error) throw next;
    return next;
  });

  return {
    window: {
      isDestroyed: () => options.destroyed ?? false,
      show,
      hide,
      webContents: { executeJavaScript, reload },
    },
    show,
    hide,
    reload,
    executeJavaScript,
  };
}

describe("loadRendererWindow", () => {
  it("shows the window after the renderer mounts on its first load", async () => {
    const fixture = createWindow({ probes: [true] });
    const load = vi.fn(async () => undefined);
    const delay = vi.fn(async () => undefined);
    const order: string[] = [];
    fixture.show.mockImplementation(() => { order.push("show"); });
    fixture.hide.mockImplementation(() => { order.push("hide"); });

    await expect(loadRendererWindow({
      window: fixture.window,
      load,
      delay,
      initialProbeAttempts: 2,
      recoveryProbeAttempts: 2,
    })).resolves.toBe(true);

    expect(load).toHaveBeenCalledOnce();
    expect(fixture.reload).not.toHaveBeenCalled();
    expect(fixture.show).toHaveBeenCalledTimes(2);
    expect(fixture.hide).toHaveBeenCalledOnce();
    expect(order).toEqual(["show", "hide", "show"]);
    expect(delay).toHaveBeenCalledWith(300);
  });

  it("performs one bounded reload when the first renderer load stays blank", async () => {
    const fixture = createWindow({ probes: [false, false, false, true] });
    const order: string[] = [];
    fixture.show.mockImplementation(() => { order.push("show"); });
    fixture.hide.mockImplementation(() => { order.push("hide"); });
    fixture.reload.mockImplementation(() => { order.push("reload"); });

    await expect(loadRendererWindow({
      window: fixture.window,
      load: async () => undefined,
      delay: async () => undefined,
      initialProbeAttempts: 2,
      recoveryProbeAttempts: 3,
    })).resolves.toBe(true);

    expect(fixture.reload).toHaveBeenCalledOnce();
    expect(fixture.executeJavaScript).toHaveBeenCalledTimes(4);
    expect(fixture.show).toHaveBeenCalledTimes(2);
    expect(fixture.hide).toHaveBeenCalledOnce();
    expect(order).toEqual(["show", "reload", "hide", "show"]);
  });

  it("never loops reloads and still exposes a usable window if recovery is exhausted", async () => {
    const fixture = createWindow({ probes: [new Error("not ready"), false, false] });

    await expect(loadRendererWindow({
      window: fixture.window,
      load: async () => undefined,
      delay: async () => undefined,
      initialProbeAttempts: 1,
      recoveryProbeAttempts: 2,
    })).resolves.toBe(false);

    expect(fixture.reload).toHaveBeenCalledOnce();
    expect(fixture.show).toHaveBeenCalledTimes(2);
    expect(fixture.hide).toHaveBeenCalledOnce();
  });

  it("does not reload or show a window that was closed during startup", async () => {
    let destroyed = false;
    const show = vi.fn();
    const hide = vi.fn();
    const reload = vi.fn();

    await expect(loadRendererWindow({
      window: {
        isDestroyed: () => destroyed,
        show,
        hide,
        webContents: {
          executeJavaScript: async () => {
            destroyed = true;
            return false;
          },
          reload,
        },
      },
      load: async () => undefined,
      delay: async () => undefined,
      initialProbeAttempts: 2,
      recoveryProbeAttempts: 2,
    })).resolves.toBe(false);

    expect(reload).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
  });

  it("bounds an unresponsive renderer probe and still performs the visibility recovery", async () => {
    const show = vi.fn();
    const hide = vi.fn();
    const reload = vi.fn();
    const operation = loadRendererWindow({
      window: {
        isDestroyed: () => false,
        show,
        hide,
        webContents: {
          executeJavaScript: () => new Promise(() => undefined),
          reload,
        },
      },
      load: async () => undefined,
      delay: async () => undefined,
      initialProbeAttempts: 1,
      recoveryProbeAttempts: 1,
      probeTimeoutMs: 5,
      stalledRecoveryDelayMs: 1,
    });

    await expect(Promise.race([
      operation,
      new Promise((_, reject) => setTimeout(() => reject(new Error("probe did not settle")), 100)),
    ])).resolves.toBe(false);

    expect(reload).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledTimes(2);
    expect(hide).toHaveBeenCalledOnce();
  });

  it("does not let a stalled initial file load block the renderer recovery", async () => {
    const fixture = createWindow({ probes: [true] });
    const operation = loadRendererWindow({
      window: fixture.window,
      load: () => new Promise(() => undefined),
      delay: async () => undefined,
      loadTimeoutMs: 5,
      initialProbeAttempts: 1,
      recoveryProbeAttempts: 1,
    });

    await expect(Promise.race([
      operation,
      new Promise((_, reject) => setTimeout(() => reject(new Error("load did not settle")), 100)),
    ])).resolves.toBe(true);

    expect(fixture.show).toHaveBeenCalledTimes(2);
    expect(fixture.hide).toHaveBeenCalledOnce();
  });
});

describe("createRendererWindowLifecycle", () => {
  it("reveals the window only after the renderer reports ready", async () => {
    vi.useFakeTimers();
    const fixture = createWindow({ probes: [] });
    const load = vi.fn(async () => undefined);
    const lifecycle = createRendererWindowLifecycle({ window: fixture.window, load });

    lifecycle.markReady();
    await vi.advanceTimersByTimeAsync(300);

    expect(load).toHaveBeenCalledOnce();
    expect(fixture.reload).not.toHaveBeenCalled();
    expect(fixture.hide).toHaveBeenCalledOnce();
    expect(fixture.show).toHaveBeenCalledOnce();
  });

  it("performs one visible reload when the renderer never reports ready", async () => {
    vi.useFakeTimers();
    const fixture = createWindow({ probes: [] });
    const lifecycle = createRendererWindowLifecycle({
      window: fixture.window,
      load: async () => undefined,
      readyTimeoutMs: 7_000,
    });

    await vi.advanceTimersByTimeAsync(7_000);
    expect(fixture.show).toHaveBeenCalledOnce();
    expect(fixture.reload).toHaveBeenCalledOnce();

    lifecycle.markReady();
    await vi.advanceTimersByTimeAsync(300);
    expect(fixture.hide).toHaveBeenCalledOnce();
    expect(fixture.show).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fixture.reload).toHaveBeenCalledOnce();
  });

  it("cancels all later window work when disposed", async () => {
    vi.useFakeTimers();
    const fixture = createWindow({ probes: [] });
    const lifecycle = createRendererWindowLifecycle({
      window: fixture.window,
      load: async () => undefined,
    });

    lifecycle.dispose();
    lifecycle.markReady();
    await vi.runAllTimersAsync();

    expect(fixture.reload).not.toHaveBeenCalled();
    expect(fixture.hide).not.toHaveBeenCalled();
    expect(fixture.show).not.toHaveBeenCalled();
  });
});
