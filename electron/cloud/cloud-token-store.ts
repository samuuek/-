import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import {
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname } from "node:path";
import { z } from "zod";

import {
  cloudAccountProfileSchema,
  type CloudAccountProfile,
} from "./cloud-account-contract";

export interface PersistedCloudAccountV1 {
  schemaVersion: 1;
  refreshToken: string;
  profile: CloudAccountProfile;
}

export class CloudTokenStoreInvalidationError extends Error {
  override readonly name = "CloudTokenStoreInvalidationError";

  constructor() {
    super("Cloud account storage could not be invalidated");
  }
}

class CloudTokenStoreShutdownError extends Error {
  override readonly name = "CloudTokenStoreShutdownError";

  constructor() {
    super("Cloud token store is shut down");
  }
}

class CloudTokenStoreCleanupError extends Error {
  override readonly name = "CloudTokenStoreCleanupError";

  constructor() {
    super("Cloud account partial cleanup failed");
  }
}

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

interface CloudTokenFileSystem {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  commitSync(source: string, destination: string, canCommit: () => boolean): boolean;
  readdir(path: string): Promise<string[]>;
  rm(path: string, options: { force: true }): Promise<void>;
}

interface CloudTokenStoreOptions {
  filePath: string;
  safeStorage: SafeStorageLike;
  fileSystem?: Partial<CloudTokenFileSystem>;
  randomUUID?: () => string;
}

const persistedCloudAccountV1Schema = z.object({
  schemaVersion: z.literal(1),
  refreshToken: z.string().min(1),
  profile: cloudAccountProfileSchema,
}).strict();

const defaultFileSystem: CloudTokenFileSystem = {
  readFile: (path) => readFile(path),
  writeFile: async (path, data) => writeFile(path, data),
  commitSync: (source, destination, canCommit) => {
    if (!canCommit()) return false;
    renameSync(source, destination);
    return true;
  },
  readdir,
  rm: async (path, options) => rm(path, options),
};

function cloneRecord(record: PersistedCloudAccountV1): PersistedCloudAccountV1 {
  return structuredClone(record);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}

export class CloudTokenStore {
  readonly #filePath: string;
  readonly #safeStorage: SafeStorageLike;
  readonly #fileSystem: CloudTokenFileSystem;
  readonly #randomUUID: () => string;
  #memoryRecord: PersistedCloudAccountV1 | null = null;
  #queue: Promise<void> = Promise.resolve();
  #generation = 0;
  #shutdown = false;

  constructor(options: CloudTokenStoreOptions) {
    this.#filePath = options.filePath;
    this.#safeStorage = options.safeStorage;
    this.#fileSystem = { ...defaultFileSystem, ...options.fileSystem };
    this.#randomUUID = options.randomUUID ?? randomUUID;
  }

  availability(): "encrypted" | "memory-only" {
    try {
      return this.#safeStorage.isEncryptionAvailable() ? "encrypted" : "memory-only";
    } catch {
      return "memory-only";
    }
  }

  load(): Promise<PersistedCloudAccountV1 | null> {
    const generation = this.#generation;
    if (this.#stopped(generation)) return Promise.resolve(null);
    return this.#enqueue(async () => {
      if (this.#stopped(generation)) return null;
      await this.#clearPartials();
      if (this.#stopped(generation)) return null;
      if (this.availability() === "memory-only") {
        return this.#memoryRecord === null ? null : cloneRecord(this.#memoryRecord);
      }
      let encrypted: Buffer;
      try {
        encrypted = await this.#fileSystem.readFile(this.#filePath);
      } catch (error) {
        if (isMissingFile(error)) return null;
        await this.#clearFiles();
        return null;
      }
      if (this.#stopped(generation)) return null;
      try {
        const serialized = this.#safeStorage.decryptString(encrypted);
        const parsed = persistedCloudAccountV1Schema.parse(JSON.parse(serialized));
        if (this.#stopped(generation)) return null;
        this.#memoryRecord = cloneRecord(parsed);
        return cloneRecord(parsed);
      } catch {
        this.#memoryRecord = null;
        await this.#clearFiles();
        return null;
      }
    });
  }

  save(record: PersistedCloudAccountV1): Promise<"saved" | "memory-only"> {
    const generation = this.#generation;
    if (this.#stopped(generation)) return Promise.reject(new CloudTokenStoreShutdownError());
    return this.#enqueue(async () => {
      if (this.#stopped(generation)) throw new CloudTokenStoreShutdownError();
      let parsed: PersistedCloudAccountV1;
      try {
        parsed = persistedCloudAccountV1Schema.parse(record);
      } catch {
        throw new Error("Cloud account record is invalid");
      }
      this.#memoryRecord = cloneRecord(parsed);
      if (this.availability() === "memory-only") {
        try {
          await this.#clearFiles();
        } catch {
          this.#memoryRecord = null;
          throw new CloudTokenStoreInvalidationError();
        }
        if (this.#stopped(generation)) throw new CloudTokenStoreShutdownError();
        return "memory-only";
      }

      const partialPath = `${this.#filePath}.${this.#randomUUID()}.partial`;
      try {
        const encrypted = this.#safeStorage.encryptString(JSON.stringify(parsed));
        await this.#fileSystem.writeFile(partialPath, encrypted);
        const committed = this.#fileSystem.commitSync(
          partialPath,
          this.#filePath,
          () => !this.#stopped(generation),
        );
        if (!committed) throw new CloudTokenStoreShutdownError();
        return "saved";
      } catch (error) {
        if (error instanceof CloudTokenStoreShutdownError || this.#stopped(generation)) {
          await this.#removePartial(partialPath);
          throw new CloudTokenStoreShutdownError();
        }
        try {
          await this.#clearFiles();
        } catch {
          this.#memoryRecord = null;
          throw new CloudTokenStoreInvalidationError();
        }
        throw new Error("Cloud account could not be stored securely");
      }
    });
  }

  clear(): Promise<void> {
    return this.#enqueue(async () => {
      this.#memoryRecord = null;
      await this.#clearFiles();
    });
  }

  shutdown(): void {
    if (this.#shutdown) return;
    this.#shutdown = true;
    this.#generation += 1;
    this.#memoryRecord = null;
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(operation, operation);
    this.#queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async #clearFiles(): Promise<void> {
    const directory = dirname(this.#filePath);
    const fileName = basename(this.#filePath);
    let names: string[] = [];
    try {
      names = await this.#fileSystem.readdir(directory);
    } catch (error) {
      if (!isMissingFile(error)) throw new Error("Cloud account storage could not be cleared");
    }
    const partialPrefix = `${fileName}.`;
    const targets = [
      this.#filePath,
      ...names
        .filter((name) => name.startsWith(partialPrefix) && name.endsWith(".partial"))
        .map((name) => `${directory}/${name}`),
    ];
    try {
      await Promise.all(targets.map((target) => this.#fileSystem.rm(target, { force: true })));
    } catch {
      throw new Error("Cloud account storage could not be cleared");
    }
  }

  async #clearPartials(): Promise<void> {
    const directory = dirname(this.#filePath);
    const fileName = basename(this.#filePath);
    let names: string[];
    try {
      names = await this.#fileSystem.readdir(directory);
    } catch (error) {
      if (isMissingFile(error)) return;
      throw new CloudTokenStoreCleanupError();
    }
    const targets = names
      .filter((name) => name.startsWith(`${fileName}.`) && name.endsWith(".partial"))
      .map((name) => `${directory}/${name}`);
    try {
      await Promise.all(targets.map((target) => this.#fileSystem.rm(target, { force: true })));
    } catch {
      throw new CloudTokenStoreCleanupError();
    }
  }

  #stopped(generation: number): boolean {
    return this.#shutdown || generation !== this.#generation;
  }

  async #removePartial(path: string): Promise<void> {
    try {
      await this.#fileSystem.rm(path, { force: true });
    } catch {
      throw new CloudTokenStoreCleanupError();
    }
  }
}
