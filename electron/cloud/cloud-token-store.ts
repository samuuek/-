import { randomUUID } from "node:crypto";
import {
  readFile,
  readdir,
  rename,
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

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

interface CloudTokenFileSystem {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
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
  rename,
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
    return this.#enqueue(async () => {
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
      try {
        const serialized = this.#safeStorage.decryptString(encrypted);
        const parsed = persistedCloudAccountV1Schema.parse(JSON.parse(serialized));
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
    return this.#enqueue(async () => {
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
        return "memory-only";
      }

      const partialPath = `${this.#filePath}.${this.#randomUUID()}.partial`;
      try {
        const encrypted = this.#safeStorage.encryptString(JSON.stringify(parsed));
        await this.#fileSystem.writeFile(partialPath, encrypted);
        await this.#fileSystem.rename(partialPath, this.#filePath);
        return "saved";
      } catch {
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
}
