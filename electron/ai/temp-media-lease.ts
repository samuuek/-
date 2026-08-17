import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

const APP_TEMP_DIRECTORY = "video-inspiration-radar-media-leases";
const MARKER_NAME = ".video-inspiration-radar-lease";
const MARKER_PREFIX = "video-inspiration-radar-temp-media-lease:v1:";
const MARKER_PATTERN = /^video-inspiration-radar-temp-media-lease:v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$/i;
const DEFAULT_DISPOSE_TIMEOUT_MS = 2_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RemoveDirectory = (target: string, options: { recursive: true; force: true }) => Promise<void>;

interface LeaseOptions {
  /** Test-only seam. Production callers always use the fixed app root beneath os.tmpdir(). */
  root?: string;
  disposeTimeoutMs?: number;
  remove?: RemoveDirectory;
  /** Test seam for proving that the absolute disposal deadline includes validation. */
  validateOwned?: (rootReal: string, directory: string, expectedMarker: string) => Promise<void>;
}

interface CleanupOptions {
  /** Test-only seam. Production callers always use the fixed app root beneath os.tmpdir(). */
  root?: string;
  maxAgeMs: number;
  now?: () => Date;
  remove?: RemoveDirectory;
}

export type TempMediaLeaseErrorCode =
  | "unsafe-task-id"
  | "unsafe-path"
  | "invalid-marker"
  | "cleanup-timeout";

export class TempMediaLeaseError extends Error {
  readonly name = "TempMediaLeaseError";

  constructor(readonly code: TempMediaLeaseErrorCode) {
    super(code);
  }
}

function appRoot(): string {
  return path.join(os.tmpdir(), APP_TEMP_DIRECTORY);
}

function safeTimeout(value: number | undefined): number {
  return Number.isSafeInteger(value) && value !== undefined && value >= 0
    ? value
    : DEFAULT_DISPOSE_TIMEOUT_MS;
}

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function assertOwnedDirectory(rootReal: string, directory: string, expectedMarker?: string): Promise<void> {
  const directoryInfo = await lstat(directory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new TempMediaLeaseError("unsafe-path");
  const directoryReal = await realpath(directory);
  if (!isContained(rootReal, directoryReal)) throw new TempMediaLeaseError("unsafe-path");
  const marker = path.join(directoryReal, MARKER_NAME);
  const markerInfo = await lstat(marker);
  if (!markerInfo.isFile() || markerInfo.isSymbolicLink()) throw new TempMediaLeaseError("invalid-marker");
  const markerContent = await readFile(marker, "utf8");
  if (expectedMarker === undefined ? !MARKER_PATTERN.test(markerContent) : markerContent !== expectedMarker) {
    throw new TempMediaLeaseError("invalid-marker");
  }
}

function boundedOperation(operation: () => Promise<void>, timeoutMs: number): Promise<void> {
  const pending = Promise.resolve().then(operation);
  return new Promise<void>((resolve, reject) => {
    let complete = false;
    const settle = (callback: () => void) => {
      if (complete) return;
      complete = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(
      () => settle(() => reject(new TempMediaLeaseError("cleanup-timeout"))),
      timeoutMs,
    );
    void pending.then(
      () => settle(resolve),
      (error: unknown) => settle(() => reject(error)),
    );
  });
}

export class TempMediaLease {
  readonly path: string;
  readonly #rootReal: string;
  readonly #directory: string;
  readonly #markerContent: string;
  readonly #remove: RemoveDirectory;
  readonly #disposeTimeoutMs: number;
  readonly #validateOwned: (rootReal: string, directory: string, expectedMarker: string) => Promise<void>;
  #disposal: Promise<void> | null = null;

  private constructor(rootReal: string, directory: string, markerContent: string, options: LeaseOptions) {
    this.#rootReal = rootReal;
    this.#directory = directory;
    this.#markerContent = markerContent;
    this.path = path.join(directory, "source-audio.bin");
    this.#remove = options.remove ?? rm;
    this.#disposeTimeoutMs = safeTimeout(options.disposeTimeoutMs);
    this.#validateOwned = options.validateOwned ?? assertOwnedDirectory;
  }

  static async create(taskId: string, options: LeaseOptions = {}): Promise<TempMediaLease> {
    if (!UUID_PATTERN.test(taskId)) throw new TempMediaLeaseError("unsafe-task-id");
    const configuredRoot = path.resolve(options.root ?? appRoot());
    await mkdir(configuredRoot, { recursive: true });
    const rootInfo = await lstat(configuredRoot);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new TempMediaLeaseError("unsafe-path");
    const rootReal = await realpath(configuredRoot);
    const directory = await mkdtemp(path.join(rootReal, `${taskId}-`));
    try {
      const directoryReal = await realpath(directory);
      if (!isContained(rootReal, directoryReal)) throw new TempMediaLeaseError("unsafe-path");
      const markerContent = `${MARKER_PREFIX}${randomUUID()}\n`;
      const markerHandle = await open(path.join(directoryReal, MARKER_NAME), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      try {
        await markerHandle.writeFile(markerContent, "utf8");
      } finally {
        await markerHandle.close();
      }
      const mediaHandle = await open(path.join(directoryReal, "source-audio.bin"), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      await mediaHandle.close();
      return new TempMediaLease(rootReal, directoryReal, markerContent, options);
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  static async cleanupExpired(options: CleanupOptions): Promise<void> {
    const root = path.resolve(options.root ?? appRoot());
    await mkdir(root, { recursive: true });
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new TempMediaLeaseError("unsafe-path");
    const rootReal = await realpath(root);
    const now = (options.now ?? (() => new Date()))().getTime();
    const maxAgeMs = Math.max(0, options.maxAgeMs);
    const remove = options.remove ?? rm;
    for (const entry of await readdir(rootReal, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const directory = path.join(rootReal, entry.name);
      try {
        await assertOwnedDirectory(rootReal, directory);
        const marker = path.join(directory, MARKER_NAME);
        const before = await stat(marker);
        if (now - before.mtimeMs < maxAgeMs) continue;
        const after = await stat(marker);
        if (after.mtimeMs !== before.mtimeMs || now - after.mtimeMs < maxAgeMs) continue;
        await boundedOperation(() => remove(directory, { recursive: true, force: true }), DEFAULT_DISPOSE_TIMEOUT_MS);
      } catch {
        // Fail closed: unknown, replaced, linked, new, or inaccessible entries are retained.
      }
    }
  }

  dispose(): Promise<void> {
    if (this.#disposal !== null) return this.#disposal;
    this.#disposal = boundedOperation(async () => {
      try {
        await this.#validateOwned(this.#rootReal, this.#directory, this.#markerContent);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      await this.#remove(this.#directory, { recursive: true, force: true });
    }, this.#disposeTimeoutMs);
    return this.#disposal;
  }
}
