import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const APP_TEMP_DIRECTORY = "video-inspiration-radar-media-leases";
const MARKER_NAME = ".video-inspiration-radar-lease";
const MARKER_PREFIX = "video-inspiration-radar-temp-media-lease:v1:";
const DEFAULT_DISPOSE_TIMEOUT_MS = 2_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const V4_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MARKER_PATTERN = new RegExp(
  `^${MARKER_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`
  + `(${UUID_PATTERN.source.slice(1, -1)}):(${V4_UUID_PATTERN.source.slice(1, -1)}):(${V4_UUID_PATTERN.source.slice(1, -1)})\\n$`,
  "i",
);

type RemoveDirectory = (target: string, options: { recursive: true; force: true }) => Promise<void>;
type ClaimDirectory = (source: string, target: string) => Promise<void>;
type ValidateOwned = (rootReal: string, directory: string, expectedMarker: string) => Promise<void>;

interface LeaseOptions {
  /** Test-only seam. Production callers always use the fixed app root beneath os.tmpdir(). */
  root?: string;
  disposeTimeoutMs?: number;
  remove?: RemoveDirectory;
  claim?: ClaimDirectory;
  /** Test seam for proving the absolute deadline covers validation. */
  validateOwned?: ValidateOwned;
}

interface CleanupOptions {
  /** Test-only seam. Production callers always use the fixed app root beneath os.tmpdir(). */
  root?: string;
  maxAgeMs: number;
  now?: () => Date;
  remove?: RemoveDirectory;
  claim?: ClaimDirectory;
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

function validMarker(value: string): boolean {
  return MARKER_PATTERN.test(value);
}

async function readOwnedMarker(rootReal: string, directory: string): Promise<string> {
  const directoryInfo = await lstat(directory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new TempMediaLeaseError("unsafe-path");
  const directoryReal = await realpath(directory);
  if (!isContained(rootReal, directoryReal)) throw new TempMediaLeaseError("unsafe-path");
  const marker = path.join(directoryReal, MARKER_NAME);
  const markerInfo = await lstat(marker);
  if (!markerInfo.isFile() || markerInfo.isSymbolicLink()) throw new TempMediaLeaseError("invalid-marker");
  const markerContent = await readFile(marker, "utf8");
  if (!validMarker(markerContent)) throw new TempMediaLeaseError("invalid-marker");
  return markerContent;
}

async function assertOwnedDirectory(rootReal: string, directory: string, expectedMarker: string): Promise<void> {
  if (await readOwnedMarker(rootReal, directory) !== expectedMarker) throw new TempMediaLeaseError("invalid-marker");
}

async function createUniqueDirectory(rootReal: string): Promise<{ directory: string; leaseId: string }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const leaseId = randomUUID();
    const directory = path.join(rootReal, leaseId);
    try {
      await mkdir(directory, { recursive: false, mode: 0o700 });
      return { directory, leaseId };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new TempMediaLeaseError("unsafe-path");
}

interface GatedOperation {
  publicResult: Promise<void>;
  drain: Promise<void>;
}

function runGatedOperation(operation: (isOpen: () => boolean) => Promise<void>, timeoutMs: number): GatedOperation {
  let open = true;
  let resolvePublic!: () => void;
  let rejectPublic!: (reason: unknown) => void;
  const publicResult = new Promise<void>((resolve, reject) => {
    resolvePublic = resolve;
    rejectPublic = reject;
  });
  const timer = setTimeout(() => {
    if (!open) return;
    open = false;
    rejectPublic(new TempMediaLeaseError("cleanup-timeout"));
  }, timeoutMs);
  const drain = Promise.resolve().then(() => operation(() => open));
  void drain.then(
    () => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      resolvePublic();
    },
    (error: unknown) => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      rejectPublic(error);
    },
  );
  // `drain` is always observed here, including failures arriving after the public deadline.
  void drain.catch(() => undefined);
  return { publicResult, drain };
}

export class TempMediaLease {
  readonly path: string;
  readonly #rootReal: string;
  readonly #markerContent: string;
  readonly #remove: RemoveDirectory;
  readonly #claim: ClaimDirectory;
  readonly #disposeTimeoutMs: number;
  readonly #validateOwned: ValidateOwned;
  #directory: string;
  #activeDisposal: Promise<void> | null = null;
  #disposed = false;

  private constructor(rootReal: string, directory: string, markerContent: string, options: LeaseOptions) {
    this.#rootReal = rootReal;
    this.#directory = directory;
    this.#markerContent = markerContent;
    this.path = path.join(directory, "source-audio.bin");
    this.#remove = options.remove ?? rm;
    this.#claim = options.claim ?? rename;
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
    const { directory, leaseId } = await createUniqueDirectory(rootReal);
    try {
      const directoryReal = await realpath(directory);
      if (!isContained(rootReal, directoryReal)) throw new TempMediaLeaseError("unsafe-path");
      const markerContent = `${MARKER_PREFIX}${taskId}:${leaseId}:${randomUUID()}\n`;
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
    const claim = options.claim ?? rename;
    for (const entry of await readdir(rootReal, { withFileTypes: true })) {
      if (!V4_UUID_PATTERN.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
      const source = path.join(rootReal, entry.name);
      const gated = runGatedOperation(async (isOpen) => {
        const expectedMarker = await readOwnedMarker(rootReal, source);
        if (!isOpen()) return;
        const beforeClaim = await stat(path.join(source, MARKER_NAME));
        if (now - beforeClaim.mtimeMs < maxAgeMs) return;
        if (!isOpen()) return;
        const claimed = path.join(rootReal, randomUUID());
        await claim(source, claimed);
        if (!isOpen()) return;
        await assertOwnedDirectory(rootReal, claimed, expectedMarker);
        if (!isOpen()) return;
        const markerInfo = await stat(path.join(claimed, MARKER_NAME));
        if (now - markerInfo.mtimeMs < maxAgeMs) return;
        if (!isOpen()) return;
        await remove(claimed, { recursive: true, force: true });
      }, DEFAULT_DISPOSE_TIMEOUT_MS);
      await gated.publicResult.catch(() => undefined);
    }
  }

  dispose(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    if (this.#activeDisposal !== null) return this.#activeDisposal;
    const gated = runGatedOperation(async (isOpen) => {
      const claimed = path.join(this.#rootReal, randomUUID());
      await this.#claim(this.#directory, claimed);
      this.#directory = claimed;
      if (!isOpen()) return;
      await this.#validateOwned(this.#rootReal, this.#directory, this.#markerContent);
      if (!isOpen()) return;
      await this.#remove(this.#directory, { recursive: true, force: true });
      this.#disposed = true;
    }, this.#disposeTimeoutMs);
    const publicResult = gated.publicResult;
    this.#activeDisposal = publicResult;
    void gated.drain.finally(() => {
      if (this.#activeDisposal === publicResult) this.#activeDisposal = null;
    }).catch(() => undefined);
    return publicResult;
  }
}
