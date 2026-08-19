import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createWindowsExactChildTreeTerminator } from "./windows-process-tree-terminator";

class Process extends EventEmitter { pid?: number; stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; kill = vi.fn(); }

describe("createWindowsExactChildTreeTerminator", () => {
  it("invokes fixed System32 taskkill directly for only the validated child pid and waits for both exits", async () => {
    const helper = new Process(); const child = new Process(); child.pid = 4242;
    const spawn = vi.fn(() => helper);
    const terminate = createWindowsExactChildTreeTerminator({ systemRoot: "C:\\Windows", spawn: spawn as never, timeoutMs: 100 });
    const pending = terminate(child, "abort");
    expect(spawn).toHaveBeenCalledWith(path.win32.join("C:\\Windows", "System32", "taskkill.exe"), ["/PID", "4242", "/T", "/F"], { shell: false, windowsHide: true, stdio: "ignore" });
    helper.exitCode = 0; helper.emit("exit", 0); await Promise.resolve();
    let settled = false; void pending.then(() => { settled = true; }); expect(settled).toBe(false);
    child.exitCode = 1; child.emit("exit", 1, null); await expect(pending).resolves.toBeUndefined();
  });

  it("rejects missing/non-positive/non-integer pid before spawning", async () => {
    const spawn = vi.fn(); const terminate = createWindowsExactChildTreeTerminator({ systemRoot: "C:\\Windows", spawn: spawn as never });
    for (const pid of [undefined, 0, -1, 1.5]) {
      const child = new Process(); child.pid = pid;
      await expect(terminate(child, "abort")).rejects.toThrow("unsafe-child-pid");
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it("is bounded when taskkill or the exact child does not confirm exit", async () => {
    vi.useFakeTimers();
    try {
      const helper = new Process(); const child = new Process(); child.pid = 99;
      const terminate = createWindowsExactChildTreeTerminator({ systemRoot: "C:\\Windows", spawn: (() => helper) as never, timeoutMs: 25 });
      const assertion = expect(terminate(child, "timeout")).rejects.toThrow("tree-termination-timeout");
      await vi.advanceTimersByTimeAsync(25);
      await assertion;
    } finally { vi.useRealTimers(); }
  });

  it("accepts a helper and exact child that had already exited", async () => {
    const helper = new Process(); helper.exitCode = 0;
    const child = new Process(); child.pid = 42; child.exitCode = 0;
    const terminate = createWindowsExactChildTreeTerminator({ systemRoot: "C:\\Windows", spawn: (() => helper) as never });
    await expect(terminate(child, "abort")).resolves.toBeUndefined();
  });

  it("rejects an already-failed taskkill helper even when the exact child exited", async () => {
    const helper = new Process(); helper.exitCode = 1;
    const child = new Process(); child.pid = 42; child.exitCode = 0;
    const terminate = createWindowsExactChildTreeTerminator({ systemRoot: "C:\\Windows", spawn: (() => helper) as never });
    await expect(terminate(child, "abort")).rejects.toThrow("tree-termination-failed");
  });
});
