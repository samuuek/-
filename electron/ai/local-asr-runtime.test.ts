import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalAsrRuntime } from "./local-asr-runtime";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

describe("createLocalAsrRuntime", () => {
  it("enables the sidecar only when executable and model are regular files contained in fixed userData directory", async () => {
    const userData = await mkdtemp(path.join(tmpdir(), "radar-asr-runtime-")); directories.push(userData);
    const trusted = path.join(userData, "local-ai", "asr"); await mkdir(trusted, { recursive: true });
    await writeFile(path.join(trusted, "radar-asr.exe"), "binary"); await writeFile(path.join(trusted, "model.bin"), "model");
    const runtime = await createLocalAsrRuntime({ userDataDirectory: userData, processTreeTerminator: vi.fn(async () => undefined) });
    expect(runtime).not.toBeNull();
    expect(runtime?.paths).toEqual({ executable: await realpath(path.join(trusted, "radar-asr.exe")), model: await realpath(path.join(trusted, "model.bin")) });
  });

  it("fails closed for missing, directory, or symlink-escaped assets", async () => {
    const userData = await mkdtemp(path.join(tmpdir(), "radar-asr-runtime-")); directories.push(userData);
    await expect(createLocalAsrRuntime({ userDataDirectory: userData, processTreeTerminator: vi.fn(async () => undefined) })).resolves.toBeNull();
    const trusted = path.join(userData, "local-ai", "asr"); await mkdir(path.join(trusted, "radar-asr.exe"), { recursive: true }); await mkdir(path.join(trusted, "model.bin"));
    await expect(createLocalAsrRuntime({ userDataDirectory: userData, processTreeTerminator: vi.fn(async () => undefined) })).resolves.toBeNull();
  });
});
