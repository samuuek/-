import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TempMediaLease, TempMediaLeaseError } from "./temp-media-lease";

const roots: string[] = [];

async function testRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "radar-lease-test-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true }))));
});

describe("TempMediaLease", () => {
  it.each(["../escape", "a/b", "a\\b", ".", "", "not-a-uuid"])("rejects unsafe task id %j before creating a directory", async (taskId) => {
    const root = await testRoot();
    await expect(TempMediaLease.create(taskId, { root })).rejects.toBeInstanceOf(TempMediaLeaseError);
    await expect(readdir(root)).resolves.toEqual([]);
  });

  it("creates unique atomic leases beneath the configured app root with an ownership marker", async () => {
    const root = await testRoot();
    const taskId = "00000000-0000-4000-8000-000000000001";
    const first = await TempMediaLease.create(taskId, { root });
    const second = await TempMediaLease.create(taskId, { root });

    expect(path.dirname(first.path)).not.toBe(path.dirname(second.path));
    expect(path.basename(path.dirname(first.path))).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(path.dirname(await realpath(first.path))).toBe(await realpath(path.dirname(first.path)));
    expect(await readFile(path.join(path.dirname(first.path), ".video-inspiration-radar-lease"), "utf8")).toMatch(/^video-inspiration-radar-temp-media-lease:v1:[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f-]{36}\n$/);

    await first.dispose();
    await second.dispose();
  });

  it("removes only its own directory and dispose is idempotent", async () => {
    const root = await testRoot();
    const sibling = path.join(root, "keep-me");
    await mkdir(sibling);
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000002", { root });
    await writeFile(lease.path, "temporary audio");

    await Promise.all([lease.dispose(), lease.dispose()]);
    await lease.dispose();

    await expect(lstat(path.dirname(lease.path))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(sibling)).resolves.toBeDefined();
  });

  it("refuses to remove a lease directory whose unique ownership marker was replaced", async () => {
    const root = await testRoot();
    const first = await TempMediaLease.create("00000000-0000-4000-8000-000000000020", { root });
    const second = await TempMediaLease.create("00000000-0000-4000-8000-000000000021", { root });
    const secondMarker = await readFile(path.join(path.dirname(second.path), ".video-inspiration-radar-lease"), "utf8");
    await writeFile(path.join(path.dirname(first.path), ".video-inspiration-radar-lease"), secondMarker);

    await expect(first.dispose()).rejects.toMatchObject({ code: "invalid-marker" });
    expect((await readdir(root)).length).toBe(2);
    await second.dispose();
  });

  it("bounds a stuck dispose operation and consumes its late rejection", async () => {
    vi.useFakeTimers();
    const root = await testRoot();
    let rejectRemove!: (reason: Error) => void;
    const remove = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectRemove = reject; }))
      .mockResolvedValueOnce(undefined);
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000003", {
      root,
      disposeTimeoutMs: 25,
      remove,
      claim: async () => undefined,
      validateOwned: async () => undefined,
    });

    const disposal = lease.dispose();
    const observed = disposal.then(
      () => ({ status: "resolved" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(remove).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(25);
    await expect(observed).resolves.toMatchObject({ status: "rejected", error: { code: "cleanup-timeout" } });
    rejectRemove(new Error("late private filesystem failure"));
    await vi.advanceTimersByTimeAsync(0);
    // The timed-out attempt remains shared until its late operation settles, then a retry may claim and remove safely.
    await expect(lease.dispose()).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("applies the dispose deadline to ownership validation, not only removal", async () => {
    vi.useFakeTimers();
    const root = await testRoot();
    let resolveValidation!: () => void;
    const validateOwned = vi.fn(() => new Promise<void>((resolve) => { resolveValidation = resolve; }));
    const remove = vi.fn(async () => undefined);
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000030", {
      root,
      disposeTimeoutMs: 20,
      validateOwned,
      remove,
      claim: async () => undefined,
    });

    const disposal = lease.dispose();
    const observed = disposal.then(
      () => ({ status: "resolved" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(validateOwned).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(20);
    await expect(observed).resolves.toMatchObject({ status: "rejected", error: { code: "cleanup-timeout" } });
    resolveValidation();
    await Promise.resolve();
    expect(remove).not.toHaveBeenCalled();
  });

  it("shares concurrent disposal, then permits a safe retry after a failed removal", async () => {
    const root = await testRoot();
    const remove = vi.fn()
      .mockRejectedValueOnce(new Error("locked"))
      .mockImplementationOnce((target: string) => rm(target, { recursive: true, force: true }));
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000031", { root, remove });
    const first = lease.dispose();
    expect(lease.dispose()).toBe(first);
    await expect(first).rejects.toThrow("locked");
    await expect(lease.dispose()).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("atomically claims before validation and refuses a symlink replacement without touching its target", async () => {
    const root = await testRoot();
    const outside = await testRoot();
    await writeFile(path.join(outside, "keep.txt"), "outside");
    const claim = vi.fn(async (source: string, target: string) => {
      await rm(source, { recursive: true, force: true });
      await symlink(outside, source, "junction");
      await rename(source, target);
    });
    const remove = vi.fn(async (target: string) => rm(target, { recursive: true, force: true }));
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000032", { root, claim, remove });

    await expect(lease.dispose()).rejects.toMatchObject({ code: "unsafe-path" });
    expect(claim).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    await expect(readFile(path.join(outside, "keep.txt"), "utf8")).resolves.toBe("outside");
  });

  it("startup cleanup removes only expired direct child leases with the exact marker", async () => {
    const root = await testRoot();
    const expired = await TempMediaLease.create("00000000-0000-4000-8000-000000000004", { root });
    const fresh = await TempMediaLease.create("00000000-0000-4000-8000-000000000005", { root });
    const unowned = path.join(root, "unowned");
    const forged = path.join(root, "forged");
    await mkdir(unowned);
    await mkdir(forged);
    await writeFile(path.join(forged, ".video-inspiration-radar-lease"), "wrong-owner\n");
    const old = new Date("2026-08-01T00:00:00Z");
    await utimes(path.join(path.dirname(expired.path), ".video-inspiration-radar-lease"), old, old);

    await TempMediaLease.cleanupExpired({
      root,
      maxAgeMs: 60_000,
      now: () => new Date("2026-08-01T00:02:00Z"),
    });

    await expect(lstat(path.dirname(expired.path))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(path.dirname(fresh.path))).resolves.toBeDefined();
    await expect(lstat(unowned)).resolves.toBeDefined();
    await expect(lstat(forged)).resolves.toBeDefined();
    await fresh.dispose();
  });

  it("startup cleanup only claims UUID-named direct children and revalidates after the claim", async () => {
    const root = await testRoot();
    const invalidName = path.join(root, "not-a-lease-id");
    await mkdir(invalidName);
    await writeFile(path.join(invalidName, ".video-inspiration-radar-lease"), "video-inspiration-radar-temp-media-lease:v1:00000000-0000-4000-8000-000000000041:00000000-0000-4000-8000-000000000042:00000000-0000-4000-8000-000000000043\n");
    const old = new Date("2026-08-01T00:00:00Z");
    await utimes(path.join(invalidName, ".video-inspiration-radar-lease"), old, old);
    const claim = vi.fn(rename);

    await TempMediaLease.cleanupExpired({ root, maxAgeMs: 1, now: () => new Date("2026-08-02T00:00:00Z"), claim });

    expect(claim).not.toHaveBeenCalled();
    await expect(lstat(invalidName)).resolves.toBeDefined();
  });

  it("startup cleanup revalidates a claimed object and never follows a raced junction replacement", async () => {
    const root = await testRoot();
    const outside = await testRoot();
    await writeFile(path.join(outside, "keep.txt"), "outside");
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000044", { root });
    const old = new Date("2026-08-01T00:00:00Z");
    await utimes(path.join(path.dirname(lease.path), ".video-inspiration-radar-lease"), old, old);
    const claim = vi.fn(async (source: string, target: string) => {
      await rm(source, { recursive: true, force: true });
      await symlink(outside, source, "junction");
      await rename(source, target);
    });
    const remove = vi.fn(async (target: string) => rm(target, { recursive: true, force: true }));

    await TempMediaLease.cleanupExpired({
      root,
      maxAgeMs: 1,
      now: () => new Date("2026-08-02T00:00:00Z"),
      claim,
      remove,
    });

    expect(claim).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    await expect(readFile(path.join(outside, "keep.txt"), "utf8")).resolves.toBe("outside");
  });

  it("startup cleanup never follows a symlink that points outside the owned root", async () => {
    const root = await testRoot();
    const outside = await testRoot();
    await writeFile(path.join(outside, ".video-inspiration-radar-lease"), "video-inspiration-radar-temp-media-lease:v1:00000000-0000-4000-8000-000000000099\n");
    const link = path.join(root, "linked-lease");
    try {
      await import("node:fs/promises").then(({ symlink }) => symlink(outside, link, "junction"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return;
      throw error;
    }

    await TempMediaLease.cleanupExpired({ root, maxAgeMs: 0, now: () => new Date("2030-01-01T00:00:00Z") });

    await expect(lstat(link)).resolves.toBeDefined();
    await expect(readFile(path.join(outside, ".video-inspiration-radar-lease"), "utf8")).resolves.toContain("video-inspiration-radar");
  });
});
