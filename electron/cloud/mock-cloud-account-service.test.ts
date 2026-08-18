import { mkdtemp, readFile, writeFile } from "node:fs/promises";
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
});
