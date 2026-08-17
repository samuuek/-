import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, utimes, writeFile } from "node:fs/promises";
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
    expect(path.dirname(await realpath(first.path))).toBe(await realpath(path.dirname(first.path)));
    expect(await readFile(path.join(path.dirname(first.path), ".video-inspiration-radar-lease"), "utf8")).toMatch(/^video-inspiration-radar-temp-media-lease:v1:[0-9a-f-]{36}\n$/);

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
    await expect(lstat(path.dirname(first.path))).resolves.toBeDefined();
    await second.dispose();
  });

  it("bounds a stuck dispose operation and consumes its late rejection", async () => {
    vi.useFakeTimers();
    const root = await testRoot();
    let rejectRemove!: (reason: Error) => void;
    const remove = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectRemove = reject; }));
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000003", {
      root,
      disposeTimeoutMs: 25,
      remove,
    });

    const disposal = lease.dispose();
    const expectation = expect(disposal).rejects.toMatchObject({ code: "cleanup-timeout" });
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(25);
    await expectation;
    rejectRemove(new Error("late private filesystem failure"));
    await Promise.resolve();
    await expect(lease.dispose()).rejects.toMatchObject({ code: "cleanup-timeout" });
  });

  it("applies the dispose deadline to ownership validation, not only removal", async () => {
    vi.useFakeTimers();
    const root = await testRoot();
    let rejectValidation!: (reason: Error) => void;
    const validateOwned = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectValidation = reject; }));
    const lease = await TempMediaLease.create("00000000-0000-4000-8000-000000000030", {
      root,
      disposeTimeoutMs: 20,
      validateOwned,
    });

    const disposal = lease.dispose();
    const expectation = expect(disposal).rejects.toMatchObject({ code: "cleanup-timeout" });
    await vi.advanceTimersByTimeAsync(20);
    await expectation;
    rejectValidation(new Error("late validation failure"));
    await Promise.resolve();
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
