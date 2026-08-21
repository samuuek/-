export interface RendererWindowLike {
  isDestroyed(): boolean;
  hide(): void;
  show(): void;
  webContents: {
    executeJavaScript(script: string, userGesture?: boolean): Promise<unknown>;
    reload(): void;
  };
}

export interface LoadRendererWindowOptions {
  window: RendererWindowLike;
  load(): Promise<void>;
  delay?: (milliseconds: number) => Promise<void>;
  initialProbeAttempts?: number;
  recoveryProbeAttempts?: number;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  stalledRecoveryDelayMs?: number;
  loadTimeoutMs?: number;
}

export interface CreateRendererWindowLifecycleOptions {
  window: RendererWindowLike;
  load(): Promise<void>;
  readyTimeoutMs?: number;
  visibilityResetMs?: number;
}

export interface RendererWindowLifecycle {
  markReady(): void;
  dispose(): void;
}

export const RENDERER_READY_CHANNEL = "radar:renderer:ready";

const RENDERER_MOUNT_PROBE =
  "Boolean(document.getElementById('root')?.childElementCount)";

function defaultDelay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function createRendererWindowLifecycle(
  options: CreateRendererWindowLifecycleOptions,
): RendererWindowLifecycle {
  const readyTimeoutMs = options.readyTimeoutMs ?? 7_000;
  const visibilityResetMs = options.visibilityResetMs ?? 300;
  let disposed = false;
  let ready = false;
  let revealTimer: ReturnType<typeof setTimeout> | null = null;

  try {
    void options.load().catch(() => undefined);
  } catch {
    // The timeout recovery below handles a synchronous navigation failure too.
  }

  const readyTimer = setTimeout(() => {
    if (disposed || ready || options.window.isDestroyed()) return;
    options.window.show();
    try {
      options.window.webContents.reload();
    } catch {
      // A concurrent close wins over the one-time recovery.
    }
  }, readyTimeoutMs);

  return {
    markReady() {
      if (disposed || ready || options.window.isDestroyed()) return;
      ready = true;
      clearTimeout(readyTimer);
      options.window.hide();
      revealTimer = setTimeout(() => {
        revealTimer = null;
        if (!disposed && !options.window.isDestroyed()) options.window.show();
      }, visibilityResetMs);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(readyTimer);
      if (revealTimer !== null) clearTimeout(revealTimer);
      revealTimer = null;
    },
  };
}

function waitForInitialLoad(
  load: () => Promise<void>,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(finish, timeoutMs);
    try {
      void load().then(finish, finish);
    } catch {
      finish();
    }
  });
}

type RendererProbeResult = "mounted" | "not-mounted" | "stalled";

function probeRendererMount(
  window: RendererWindowLike,
  timeoutMs: number,
): Promise<RendererProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: RendererProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    const timeout = setTimeout(() => { settle("stalled"); }, timeoutMs);
    try {
      void window.webContents.executeJavaScript(RENDERER_MOUNT_PROBE, true).then(
        (value) => { settle(value === true ? "mounted" : "not-mounted"); },
        () => { settle("not-mounted"); },
      );
    } catch {
      settle("not-mounted");
    }
  });
}

async function waitForRendererMount(
  window: RendererWindowLike,
  attempts: number,
  intervalMs: number,
  probeTimeoutMs: number,
  delay: (milliseconds: number) => Promise<void>,
): Promise<{ mounted: boolean; stalled: boolean }> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (window.isDestroyed()) return { mounted: false, stalled: false };
    const result = await probeRendererMount(window, probeTimeoutMs);
    if (result === "mounted") return { mounted: true, stalled: false };
    if (result === "stalled") return { mounted: false, stalled: true };
    if (attempt + 1 < attempts) await delay(intervalMs);
  }
  return { mounted: false, stalled: false };
}

export async function loadRendererWindow(
  options: LoadRendererWindowOptions,
): Promise<boolean> {
  const delay = options.delay ?? defaultDelay;
  const initialProbeAttempts = options.initialProbeAttempts ?? 20;
  const recoveryProbeAttempts = options.recoveryProbeAttempts ?? 200;
  const probeIntervalMs = options.probeIntervalMs ?? 50;
  const probeTimeoutMs = options.probeTimeoutMs ?? 250;
  const stalledRecoveryDelayMs = options.stalledRecoveryDelayMs ?? 7_000;
  const loadTimeoutMs = options.loadTimeoutMs ?? 2_000;

  // A failed or wedged file navigation must not prevent the one bounded recovery below.
  await waitForInitialLoad(options.load, loadTimeoutMs);

  if (options.window.isDestroyed()) return false;
  const initialProbe = await waitForRendererMount(
    options.window,
    initialProbeAttempts,
    probeIntervalMs,
    probeTimeoutMs,
    delay,
  );
  let mounted = initialProbe.mounted;

  let shown = false;
  if (!mounted && !options.window.isDestroyed()) {
    // On some Windows/Chromium combinations the first packaged module load remains
    // suspended while the BrowserWindow is hidden. Make the surface visible before
    // the one recovery reload; this matches the reliable user-initiated reload path.
    options.window.show();
    shown = true;
    try {
      options.window.webContents.reload();
    } catch {
      // The window may have closed between the lifecycle check and reload.
    }
    const recoveryProbe = await waitForRendererMount(
      options.window,
      recoveryProbeAttempts,
      probeIntervalMs,
      probeTimeoutMs,
      delay,
    );
    mounted = recoveryProbe.mounted;
    if (recoveryProbe.stalled && !options.window.isDestroyed()) {
      await delay(stalledRecoveryDelayMs);
    }
  }

  if (!options.window.isDestroyed()) {
    if (!shown) options.window.show();
    if (!options.window.isDestroyed()) {
      // Force a second native presentation after Chromium has produced its first frame.
      // This prevents a reproducible Windows state where the DOM is mounted but the
      // BrowserWindow surface remains white until a manual refresh or DevTools toggle.
      options.window.hide();
      await delay(300);
      if (!options.window.isDestroyed()) options.window.show();
    }
  }
  return mounted;
}
