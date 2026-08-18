import { renameSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { MockCloudAccountService } from "./mock-cloud-account-service";

const profile = {
  id: "user_e2e",
  displayName: "测试用户",
  maskedEmail: "t***@example.com",
  plan: "free",
  capabilities: ["cloudAccountV1"],
  updatedAt: "2026-08-18T00:00:00.000Z",
};

describe("MockCloudAccountService", () => {
  it("starts signed out and authenticates only after the explicit one-time callback", async () => {
    const service = new MockCloudAccountService();
    const progress = vi.fn();
    service.subscribe(progress);

    expect(service.snapshot()).toEqual({
      status: "signed-out",
      profile: null,
      persistence: "memory-only",
      error: null,
    });
    await service.initialize();
    expect(service.snapshot().status).toBe("signed-out");
    expect(progress).not.toHaveBeenCalled();

    await expect(service.startLogin()).resolves.toEqual({ status: "browser-opened" });
    expect(service.snapshot()).toEqual({
      status: "authorizing",
      profile: null,
      persistence: "memory-only",
      error: null,
    });

    const callback = "video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state";
    await service.handleCallback(callback);
    expect(service.snapshot()).toEqual({
      status: "authenticated",
      profile,
      persistence: "memory-only",
      error: null,
    });
    expect(progress).toHaveBeenCalledTimes(2);

    await service.handleCallback(callback);
    expect(service.snapshot().status).toBe("authenticated");
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it("persists only a non-secret E2E state marker for restart and removes it on logout", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-cloud-e2e-"));
    const stateFilePath = path.join(directory, "cloud-account-e2e-state.json");
    const first = new MockCloudAccountService({ stateFilePath });

    await first.initialize();
    await first.startLogin();
    await first.handleCallback("video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state");
    const serialized = await readFile(stateFilePath, "utf8");
    expect(JSON.parse(serialized)).toEqual({ schemaVersion: 1, authenticated: true });
    expect(serialized).not.toMatch(/access|refresh|token|secret|email|user_e2e/i);

    const restarted = new MockCloudAccountService({ stateFilePath });
    expect(restarted.snapshot().status).toBe("signed-out");
    await restarted.initialize();
    expect(restarted.snapshot()).toEqual({
      status: "offline-cached",
      profile,
      persistence: "memory-only",
      error: null,
    });

    await restarted.logout();
    expect(restarted.snapshot().status).toBe("signed-out");
    await expect(readFile(stateFilePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refreshes an offline fixture once and expires the next refresh without retaining restart state", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-cloud-e2e-refresh-"));
    const stateFilePath = path.join(directory, "cloud-account-e2e-state.json");
    await writeFile(stateFilePath, JSON.stringify({ schemaVersion: 1, authenticated: true }), "utf8");
    const service = new MockCloudAccountService({ stateFilePath });

    await service.initialize();
    expect(service.snapshot().status).toBe("offline-cached");
    await service.refresh();
    expect(service.snapshot().status).toBe("authenticated");
    await service.refresh();
    expect(service.snapshot()).toEqual({
      status: "expired",
      profile: null,
      persistence: "memory-only",
      error: "Authentication expired",
    });
    await expect(readFile(stateFilePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("becomes terminal on shutdown and never accepts later account work", async () => {
    const service = new MockCloudAccountService();
    await service.shutdown();

    expect(service.snapshot()).toEqual({
      status: "unavailable",
      profile: null,
      persistence: "memory-only",
      error: "Cloud service is unavailable",
    });
    await expect(service.startLogin()).resolves.toEqual({ status: "unavailable" });
    expect(service.snapshot()).toEqual({
      status: "unavailable",
      profile: null,
      persistence: "memory-only",
      error: "Cloud service is unavailable",
    });
  });

  it("joins a pending callback during shutdown and removes any late restart marker", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-cloud-e2e-shutdown-"));
    const stateFilePath = path.join(directory, "nested", "cloud-account-e2e-state.json");
    const service = new MockCloudAccountService({ stateFilePath });
    const callback = "video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state";

    await service.startLogin();
    const pendingCallback = service.handleCallback(callback);
    await service.shutdown();
    await pendingCallback;

    expect(service.snapshot()).toEqual({
      status: "unavailable",
      profile: null,
      persistence: "memory-only",
      error: "Cloud service is unavailable",
    });
    await expect(readFile(stateFilePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("bounds shutdown when pending callback persistence ignores cancellation", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-cloud-e2e-bounded-"));
    const stateFilePath = path.join(directory, "cloud-account-e2e-state.json");
    const blockedMkdir = vi.fn(() => new Promise<void>(() => undefined));
    const service = new MockCloudAccountService({
      stateFilePath,
      shutdownTimeoutMs: 5,
      fileSystem: {
        commit: () => undefined,
        mkdir: blockedMkdir,
        readFile: (filePath) => readFile(filePath, "utf8"),
        remove: (filePath) => rm(filePath, { force: true }),
        writeFile: (filePath, value) => writeFile(filePath, value, "utf8"),
      },
    });

    await service.startLogin();
    void service.handleCallback("video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state");
    await Promise.resolve();
    const startedAt = Date.now();
    await service.shutdown();

    expect(blockedMkdir).toHaveBeenCalledOnce();
    expect(Date.now() - startedAt).toBeLessThan(250);
    expect(service.snapshot().status).toBe("unavailable");
    await expect(readFile(stateFilePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uses one shutdown deadline when callback persistence and cleanup never settle", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-cloud-e2e-absolute-deadline-"));
    const stateFilePath = path.join(directory, "cloud-account-e2e-state.json");
    let notifyWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => { notifyWriteStarted = resolve; });
    const never = () => new Promise<void>(() => undefined);
    const service = new MockCloudAccountService({
      stateFilePath,
      shutdownTimeoutMs: 5,
      fileSystem: {
        commit: () => undefined,
        mkdir: async () => undefined,
        readFile: (filePath) => readFile(filePath, "utf8"),
        remove: never,
        writeFile: () => {
          notifyWriteStarted();
          return never();
        },
      },
    });

    await service.startLogin();
    void service.handleCallback("video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state");
    await writeStarted;
    const shutdownFinished = await Promise.race([
      service.shutdown().then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 100)),
    ]);

    expect(shutdownFinished).toBe(true);
    expect(service.snapshot().status).toBe("unavailable");
    await expect(readFile(stateFilePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never commits a late callback marker when shutdown cleanup hangs", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "radar-cloud-e2e-late-write-"));
    const stateFilePath = path.join(directory, "cloud-account-e2e-state.json");
    let notifyWriteStarted!: () => void;
    let releaseWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => { notifyWriteStarted = resolve; });
    const writeRelease = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const service = new MockCloudAccountService({
      stateFilePath,
      shutdownTimeoutMs: 5,
      fileSystem: {
        commit: (fromPath, toPath) => renameSync(fromPath, toPath),
        mkdir: async () => undefined,
        readFile: (filePath) => readFile(filePath, "utf8"),
        remove: () => new Promise<void>(() => undefined),
        writeFile: async (filePath, value) => {
          notifyWriteStarted();
          await writeRelease;
          await writeFile(filePath, value, "utf8");
        },
      },
    });

    await service.startLogin();
    const pendingCallback = service.handleCallback(
      "video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state",
    );
    await writeStarted;
    const pendingShutdown = service.shutdown();
    releaseWrite();
    await pendingShutdown;
    const callbackFinished = await Promise.race([
      pendingCallback.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 100)),
    ]);

    expect(callbackFinished).toBe(true);
    expect(service.snapshot().status).toBe("unavailable");
    await expect(readFile(stateFilePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
