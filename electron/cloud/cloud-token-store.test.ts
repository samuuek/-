import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CloudAccountProfile } from "./cloud-account-contract";
import { CloudTokenStore, type PersistedCloudAccountV1 } from "./cloud-token-store";

const profile: CloudAccountProfile = {
  id: "user_123",
  displayName: "王小明",
  maskedEmail: "x***g@example.com",
  plan: "free",
  capabilities: ["cloudAccountV1"],
  updatedAt: "2026-08-18T00:00:00.000Z",
};

const record: PersistedCloudAccountV1 = {
  schemaVersion: 1,
  refreshToken: "secret-refresh-token",
  profile,
};

const createdDirectories: string[] = [];

async function filePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "cloud-token-store-"));
  createdDirectories.push(directory);
  return join(directory, "cloud-account.bin");
}

function safeStorage(available = true) {
  return {
    isEncryptionAvailable: vi.fn(() => available),
    encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${Buffer.from(value).toString("base64")}`, "utf8")),
    decryptString: vi.fn((value: Buffer) => {
      const serialized = value.toString("utf8");
      if (!serialized.startsWith("encrypted:")) throw new Error("decrypt failed secret-refresh-token");
      return Buffer.from(serialized.slice("encrypted:".length), "base64").toString("utf8");
    }),
  };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(createdDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("CloudTokenStore", () => {
  it("round trips only a strict schema-v1 record through encrypted bytes", async () => {
    const path = await filePath();
    const crypto = safeStorage();
    const store = new CloudTokenStore({ filePath: path, safeStorage: crypto });

    await expect(store.save(record)).resolves.toBe("saved");
    expect(await readFile(path, "utf8")).toMatch(/^encrypted:/);
    expect(await readFile(path, "utf8")).not.toContain("secret-refresh-token");
    await expect(store.load()).resolves.toEqual(record);
  });

  it("writes a unique sibling partial and atomically renames it", async () => {
    const path = await filePath();
    const writes: string[] = [];
    const renames: Array<[string, string]> = [];
    const store = new CloudTokenStore({
      filePath: path,
      safeStorage: safeStorage(),
      fileSystem: {
        writeFile: async (target, data) => { writes.push(target); await writeFile(target, data); },
        commitSync: (source, target, canCommit) => {
          if (!canCommit()) return false;
          renames.push([source, target]);
          renameSync(source, target);
          return true;
        },
      },
    });

    await store.save(record);

    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/cloud-account\.bin\.[0-9a-f-]+\.partial$/);
    expect(renames).toEqual([[writes[0]!, path]]);
    expect(await readdir(join(path, ".."))).toEqual(["cloud-account.bin"]);
  });

  it("serializes concurrent saves through one file queue", async () => {
    const path = await filePath();
    let activeWrites = 0;
    let maximumActiveWrites = 0;
    const store = new CloudTokenStore({
      filePath: path,
      safeStorage: safeStorage(),
      fileSystem: {
        writeFile: async (target, data) => {
          activeWrites += 1;
          maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
          await new Promise((resolve) => setTimeout(resolve, 5));
          await writeFile(target, data);
          activeWrites -= 1;
        },
      },
    });
    const rotated = { ...record, refreshToken: "rotated-refresh-token" };

    await Promise.all([store.save(record), store.save(rotated)]);

    expect(maximumActiveWrites).toBe(1);
    await expect(store.load()).resolves.toEqual(rotated);
  });

  it("rejects extra persisted fields and physically deletes final and partial state", async () => {
    const path = await filePath();
    const crypto = safeStorage();
    const partial = `${path}.stale.partial`;
    await writeFile(path, crypto.encryptString(JSON.stringify({ ...record, accessToken: "must-not-persist" })));
    await writeFile(partial, "stale");
    const store = new CloudTokenStore({ filePath: path, safeStorage: crypto });

    await expect(store.load()).resolves.toBeNull();
    await expect(readdir(join(path, ".."))).resolves.toEqual([]);
  });

  it.each(["decrypt", "parse"])("physically clears state after a %s failure without leaking token values", async (failure) => {
    const path = await filePath();
    const crypto = safeStorage();
    const partial = `${path}.stale.partial`;
    await writeFile(path, failure === "decrypt" ? "corrupt secret-refresh-token" : crypto.encryptString("not-json secret-refresh-token"));
    await writeFile(partial, "stale secret-refresh-token");
    const store = new CloudTokenStore({ filePath: path, safeStorage: crypto });

    try {
      await store.load();
    } catch (error) {
      expect(String(error)).not.toContain("secret-refresh-token");
    }
    await expect(readdir(join(path, ".."))).resolves.toEqual([]);
  });

  it("retains a memory-only session and writes no file when encryption is unavailable", async () => {
    const path = await filePath();
    const store = new CloudTokenStore({ filePath: path, safeStorage: safeStorage(false) });

    expect(store.availability()).toBe("memory-only");
    await expect(store.save(record)).resolves.toBe("memory-only");
    await expect(store.load()).resolves.toEqual(record);
    await expect(readdir(join(path, ".."))).resolves.toEqual([]);
  });

  it("physically removes stale encrypted state before switching to memory-only", async () => {
    const path = await filePath();
    let available = true;
    const crypto = safeStorage();
    crypto.isEncryptionAvailable.mockImplementation(() => available);
    const store = new CloudTokenStore({ filePath: path, safeStorage: crypto });
    await store.save(record);
    await writeFile(`${path}.stale.partial`, "stale");

    available = false;
    const replacement = { ...record, refreshToken: "memory-only-replacement" };

    await expect(store.save(replacement)).resolves.toBe("memory-only");
    await expect(store.load()).resolves.toEqual(replacement);
    await expect(readdir(join(path, ".."))).resolves.toEqual([]);
  });

  it.each(["encryption", "write"] as const)(
    "physically invalidates old final and partial state after a failed replacement %s",
    async (failure) => {
      const path = await filePath();
      const crypto = safeStorage();
      let writes = 0;
      const store = new CloudTokenStore({
        filePath: path,
        safeStorage: crypto,
        fileSystem: failure === "write" ? {
          writeFile: async (target, data) => {
            writes += 1;
            if (writes === 2) throw new Error("write failed memory-only-replacement");
            await writeFile(target, data);
          },
        } : undefined,
      });
      await store.save(record);
      await writeFile(`${path}.stale.partial`, "stale");
      if (failure === "encryption") {
        crypto.encryptString.mockImplementationOnce(() => {
          throw new Error("encryption failed memory-only-replacement");
        });
      }

      let failureText = "";
      try {
        await store.save({ ...record, refreshToken: "memory-only-replacement" });
      } catch (error) {
        failureText = String(error);
      }

      expect(failureText).toBe("Error: Cloud account could not be stored securely");
      expect(failureText).not.toContain("memory-only-replacement");
      await expect(readdir(join(path, ".."))).resolves.toEqual([]);
    },
  );

  it("reports an invalidation failure instead of claiming a safe memory-only transition", async () => {
    const path = await filePath();
    const crypto = safeStorage();
    const store = new CloudTokenStore({
      filePath: path,
      safeStorage: crypto,
      fileSystem: {
        rm: async () => { throw new Error("delete failed secret-refresh-token"); },
      },
    });
    await store.save(record);
    crypto.encryptString.mockImplementationOnce(() => {
      throw new Error("encryption failed replacement-refresh-token");
    });

    await expect(store.save({ ...record, refreshToken: "replacement-refresh-token" }))
      .rejects.toThrow("Cloud account storage could not be invalidated");
    await expect(store.load()).resolves.toEqual(record);
  });

  it("synchronously wipes its memory-only credential and blocks saves after shutdown", async () => {
    const path = await filePath();
    const store = new CloudTokenStore({ filePath: path, safeStorage: safeStorage(false) });
    await store.save(record);

    store.shutdown();

    await expect(store.load()).resolves.toBeNull();
    await expect(store.save({ ...record, refreshToken: "post-shutdown-refresh-token" }))
      .rejects.toThrow("Cloud token store is shut down");
    await expect(readdir(join(path, ".."))).resolves.toEqual([]);
  });

  it("cancels an in-progress replacement before rename and preserves the pre-shutdown final", async () => {
    const path = await filePath();
    const crypto = safeStorage();
    let writes = 0;
    let releaseWrite!: () => void;
    let markWriteStarted!: () => void;
    const writeRelease = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve; });
    const store = new CloudTokenStore({
      filePath: path,
      safeStorage: crypto,
      fileSystem: {
        writeFile: async (target, data) => {
          writes += 1;
          if (writes === 2) {
            markWriteStarted();
            await writeRelease;
          }
          await writeFile(target, data);
        },
      },
    });
    await store.save(record);
    const replacement = store.save({ ...record, refreshToken: "replacement-refresh-token" });
    const replacementOutcome = replacement.then(
      () => "resolved",
      (error: unknown) => String(error),
    );
    await writeStarted;

    store.shutdown();
    releaseWrite();

    await expect(replacementOutcome).resolves.toBe(
      "CloudTokenStoreShutdownError: Cloud token store is shut down",
    );
    const restarted = new CloudTokenStore({ filePath: path, safeStorage: crypto });
    await expect(restarted.load()).resolves.toEqual(record);
    await expect(readdir(join(path, ".."))).resolves.toEqual(["cloud-account.bin"]);
  });

  it("closes the generation at the exact final-commit boundary before synchronous rename", async () => {
    const path = await filePath();
    const crypto = safeStorage();
    let armShutdown = false;
    let store!: CloudTokenStore;
    store = new CloudTokenStore({
      filePath: path,
      safeStorage: crypto,
      fileSystem: {
        commitSync: (source, target, canCommit) => {
          if (armShutdown) store.shutdown();
          if (!canCommit()) return false;
          renameSync(source, target);
          return true;
        },
      },
    });
    await store.save(record);
    armShutdown = true;

    await expect(store.save({ ...record, refreshToken: "post-shutdown-replacement" }))
      .rejects.toThrow("Cloud token store is shut down");

    const restarted = new CloudTokenStore({ filePath: path, safeStorage: crypto });
    await expect(restarted.load()).resolves.toEqual(record);
    await expect(readdir(join(path, ".."))).resolves.toEqual(["cloud-account.bin"]);
  });

  it("reports cancelled-partial cleanup failure and a fresh load removes the abandoned partial", async () => {
    const path = await filePath();
    const crypto = safeStorage();
    let writes = 0;
    let releaseWrite!: () => void;
    let markWriteStarted!: () => void;
    let failPartialRemoval = true;
    const writeRelease = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve; });
    const store = new CloudTokenStore({
      filePath: path,
      safeStorage: crypto,
      fileSystem: {
        writeFile: async (target, data) => {
          writes += 1;
          if (writes === 2) {
            markWriteStarted();
            await writeRelease;
          }
          await writeFile(target, data);
        },
        rm: async (target, options) => {
          if (target.endsWith(".partial") && failPartialRemoval) {
            failPartialRemoval = false;
            throw new Error("cleanup failed replacement-refresh-token");
          }
          await import("node:fs/promises").then((fs) => fs.rm(target, options));
        },
      },
    });
    await store.save(record);
    const replacementOutcome = store.save({ ...record, refreshToken: "replacement-refresh-token" }).then(
      () => "resolved",
      (error: unknown) => String(error),
    );
    await writeStarted;

    store.shutdown();
    releaseWrite();

    await expect(replacementOutcome).resolves.toBe(
      "CloudTokenStoreCleanupError: Cloud account partial cleanup failed",
    );
    expect((await readdir(join(path, ".."))).sort()).toEqual([
      "cloud-account.bin",
      expect.stringMatching(/^cloud-account\.bin\..+\.partial$/),
    ]);
    const restarted = new CloudTokenStore({ filePath: path, safeStorage: crypto });
    await expect(restarted.load()).resolves.toEqual(record);
    await expect(readdir(join(path, ".."))).resolves.toEqual(["cloud-account.bin"]);
  });

  it("clear removes the final file, every sibling partial, and its memory record", async () => {
    const path = await filePath();
    const store = new CloudTokenStore({ filePath: path, safeStorage: safeStorage() });
    await store.save(record);
    await writeFile(`${path}.one.partial`, "stale");
    await writeFile(`${path}.two.partial`, "stale");

    await store.clear();

    await expect(store.load()).resolves.toBeNull();
    await expect(readdir(join(path, ".."))).resolves.toEqual([]);
  });
});
