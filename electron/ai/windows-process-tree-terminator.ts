import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";
import type { ManagedAsrChildProcess, ProcessTreeTerminator } from "./asr-sidecar";

interface HelperProcess {
  exitCode: number | null;
  once(event: "exit", listener: (code: number | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "exit", listener: (code: number | null) => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
  kill(): unknown;
}
type SpawnHelper = (command: string, args: readonly string[], options: { shell: false; windowsHide: true; stdio: "ignore" }) => HelperProcess;
interface Options { systemRoot: string; spawn?: SpawnHelper; timeoutMs?: number }

export function createWindowsExactChildTreeTerminator(options: Options): ProcessTreeTerminator {
  if (!path.win32.isAbsolute(options.systemRoot)) throw new Error("unsafe-system-root");
  const taskkill = path.win32.join(options.systemRoot, "System32", "taskkill.exe");
  const spawn = options.spawn ?? ((command, args, spawnOptions) => nodeSpawn(command, args, spawnOptions) as HelperProcess);
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs !== undefined && options.timeoutMs > 0 ? options.timeoutMs : 5_000;
  return async (child: ManagedAsrChildProcess) => {
    const pid = child.pid;
    if (!Number.isSafeInteger(pid) || pid === undefined || pid <= 0) throw new Error("unsafe-child-pid");
    const helper = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], { shell: false, windowsHide: true, stdio: "ignore" });
    if (helper.exitCode !== null && helper.exitCode !== 0) throw new Error("tree-termination-failed");
    await new Promise<void>((resolve, reject) => {
      let helperExited = helper.exitCode !== null;
      let childExited = (child as ManagedAsrChildProcess & { exitCode?: number | null }).exitCode !== null
        && (child as ManagedAsrChildProcess & { exitCode?: number | null }).exitCode !== undefined;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        if (error === undefined && (!helperExited || !childExited)) return;
        settled = true; clearTimeout(timer);
        helper.removeListener("exit", onHelperExit); helper.removeListener("error", onHelperError);
        child.removeListener("exit", onChildExit);
        error === undefined ? resolve() : reject(error);
      };
      const onHelperExit = (code: number | null) => {
        if (code !== 0) { finish(new Error("tree-termination-failed")); return; }
        helperExited = true; finish();
      };
      const onHelperError = () => finish(new Error("tree-termination-failed"));
      const onChildExit = () => { childExited = true; finish(); };
      helper.once("exit", onHelperExit); helper.once("error", onHelperError); child.once("exit", onChildExit);
      const timer = setTimeout(() => { try { helper.kill(); } catch { /* bounded rejection is authoritative */ } finish(new Error("tree-termination-timeout")); }, timeoutMs);
      finish();
    });
  };
}
