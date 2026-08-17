interface SpawnedElectronChild {
  exitCode: number | null;
  killed: boolean;
  once(event: "exit", listener: () => void): unknown;
  removeListener(event: "exit", listener: () => void): unknown;
  kill(): boolean;
}

export interface ElectronApplicationLike {
  process(): SpawnedElectronChild;
  evaluate(...args: any[]): Promise<any>;
}

export interface ElectronQuitOptions {
  gracefulTimeoutMs?: number;
  forcedTimeoutMs?: number;
}

function boundedTimeout(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value >= 0 ? value : fallback;
}

function waitForExit(child: SpawnedElectronChild, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (exited: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.removeListener("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    child.once("exit", onExit);
    const timeout = setTimeout(() => finish(false), timeoutMs);
  });
}

export async function quitElectronApp(
  electronApp: ElectronApplicationLike,
  options: ElectronQuitOptions = {},
): Promise<void> {
  const child = electronApp.process();
  if (child.exitCode !== null) return;
  const gracefulTimeoutMs = boundedTimeout(options.gracefulTimeoutMs, 5_000);
  const forcedTimeoutMs = boundedTimeout(options.forcedTimeoutMs, 1_000);
  try {
    await electronApp.evaluate(({ app }: { app: { quit(): void } }) => {
      setTimeout(() => app.quit(), 0);
    });
  } catch {
    // The child may already be exiting; the bounded process wait below is authoritative.
  }
  if (await waitForExit(child, gracefulTimeoutMs)) return;
  if (child.exitCode === null && !child.killed) child.kill();
  await waitForExit(child, forcedTimeoutMs);
}
