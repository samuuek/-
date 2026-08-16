import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Platform } from "../../src/domain/video";

export type AccountStatus = "logged-out" | "authenticated" | "expired" | "verification-required";

export interface SessionMetadata {
  platform: Platform;
  profileDirectory: string;
  status: AccountStatus;
  lastVerifiedAt: string | null;
}

export type ProtectedStorageAvailability =
  | { available: true }
  | { available: false; reason: "safe-storage-unavailable" };

export type CredentialStoreSaveResult =
  | { status: "stored" }
  | { status: "unavailable"; reason: "safe-storage-unavailable" };

export interface SessionMetadataStore {
  readonly availability: ProtectedStorageAvailability;
  load(platform: Platform): Promise<SessionMetadata | null>;
  save(record: SessionMetadata): Promise<CredentialStoreSaveResult>;
  remove(platform: Platform): Promise<void>;
}

interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

interface CredentialStoreOptions {
  filePath: string;
  safeStorage: SafeStorageAdapter;
  readFile?: (filePath: string) => Promise<Buffer>;
  writeFile?: (filePath: string, contents: Buffer) => Promise<void>;
  removeFile?: (filePath: string) => Promise<void>;
}

const allowedKeys = new Set<keyof SessionMetadata>([
  "platform",
  "profileDirectory",
  "status",
  "lastVerifiedAt",
]);
const allowedPlatforms = new Set<Platform>(["douyin", "xiaohongshu"]);
const allowedStatuses = new Set<AccountStatus>([
  "logged-out",
  "authenticated",
  "expired",
  "verification-required",
]);

export class UnsafeCredentialValueError extends Error {
  constructor() {
    super("Credential-like values must stay in the Chromium profile");
    this.name = "UnsafeCredentialValueError";
  }
}

function isSessionMetadata(value: unknown): value is SessionMetadata {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowedKeys.has(key as keyof SessionMetadata))) return false;
  return allowedPlatforms.has(record.platform as Platform)
    && typeof record.profileDirectory === "string"
    && record.profileDirectory.length > 0
    && allowedStatuses.has(record.status as AccountStatus)
    && (record.lastVerifiedAt === null || typeof record.lastVerifiedAt === "string");
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export class CredentialStore implements SessionMetadataStore {
  readonly availability: ProtectedStorageAvailability;
  private readonly readEncryptedFile: (filePath: string) => Promise<Buffer>;
  private readonly writeEncryptedFile: (filePath: string, contents: Buffer) => Promise<void>;
  private readonly removeEncryptedFile: (filePath: string) => Promise<void>;

  constructor(private readonly options: CredentialStoreOptions) {
    this.availability = options.safeStorage.isEncryptionAvailable()
      ? { available: true }
      : { available: false, reason: "safe-storage-unavailable" };
    this.readEncryptedFile = options.readFile ?? readFile;
    this.writeEncryptedFile = options.writeFile ?? (async (filePath, contents) => {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, contents);
    });
    this.removeEncryptedFile = options.removeFile ?? (async (filePath) => {
      await rm(filePath, { force: true });
    });
  }

  async load(platform: Platform): Promise<SessionMetadata | null> {
    if (!this.availability.available) return null;
    const records = await this.readRecords();
    return records[platform] ?? null;
  }

  async save(record: SessionMetadata): Promise<CredentialStoreSaveResult> {
    if (!isSessionMetadata(record)) throw new UnsafeCredentialValueError();
    if (!this.availability.available) return { status: "unavailable", reason: this.availability.reason };
    const records = await this.readRecords();
    records[record.platform] = record;
    const encrypted = this.options.safeStorage.encryptString(JSON.stringify(records));
    await this.writeEncryptedFile(this.options.filePath, encrypted);
    return { status: "stored" };
  }

  async remove(platform: Platform): Promise<void> {
    if (!this.availability.available) return;
    const records = await this.readRecords();
    if (!(platform in records)) return;
    delete records[platform];
    if (Object.keys(records).length === 0) {
      await this.removeEncryptedFile(this.options.filePath);
      return;
    }
    const encrypted = this.options.safeStorage.encryptString(JSON.stringify(records));
    await this.writeEncryptedFile(this.options.filePath, encrypted);
  }

  private async readRecords(): Promise<Partial<Record<Platform, SessionMetadata>>> {
    try {
      const encrypted = await this.readEncryptedFile(this.options.filePath);
      const parsed: unknown = JSON.parse(this.options.safeStorage.decryptString(encrypted));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
      const records: Partial<Record<Platform, SessionMetadata>> = {};
      for (const platform of allowedPlatforms) {
        const value = (parsed as Record<string, unknown>)[platform];
        if (isSessionMetadata(value) && value.platform === platform) records[platform] = value;
      }
      return records;
    } catch (error) {
      if (isMissingFile(error)) return {};
      throw error;
    }
  }
}
