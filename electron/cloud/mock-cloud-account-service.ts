import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { renameSync } from "node:fs";
import { dirname } from "node:path";

import type { CloudAccountProfile } from "./cloud-account-contract";
import type { CloudAccountSnapshot } from "./cloud-account-service";

const PROFILE: CloudAccountProfile = {
  id: "user_e2e",
  displayName: "测试用户",
  maskedEmail: "t***@example.com",
  plan: "free",
  capabilities: ["cloudAccountV1"],
  updatedAt: "2026-08-18T00:00:00.000Z",
};

const SIGNED_OUT: CloudAccountSnapshot = {
  status: "signed-out",
  profile: null,
  persistence: "memory-only",
  error: null,
};

const UNAVAILABLE: CloudAccountSnapshot = {
  status: "unavailable",
  profile: null,
  persistence: "memory-only",
  error: "Cloud service is unavailable",
};

const CALLBACK_URL = "video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state";

function immutableSnapshot(snapshot: CloudAccountSnapshot): CloudAccountSnapshot {
  const result = structuredClone(snapshot);
  if (result.profile !== null) {
    Object.freeze(result.profile.capabilities);
    Object.freeze(result.profile);
  }
  return Object.freeze(result);
}

interface MockCloudAccountServiceOptions {
  stateFilePath?: string;
  shutdownTimeoutMs?: number;
  fileSystem?: MockCloudAccountFileSystem;
}

interface MockCloudAccountFileSystem {
  commit(fromPath: string, toPath: string): void;
  mkdir(path: string): Promise<unknown>;
  readFile(path: string): Promise<string>;
  remove(path: string): Promise<void>;
  writeFile(path: string, value: string): Promise<void>;
}

export class MockCloudAccountService {
  readonly #stateFilePath: string | undefined;
  readonly #shutdownTimeoutMs: number;
  readonly #fileSystem: MockCloudAccountFileSystem;
  readonly #listeners = new Set<(snapshot: CloudAccountSnapshot) => void>();
  readonly #pendingCallbacks = new Set<Promise<CloudAccountSnapshot>>();
  #state = immutableSnapshot(SIGNED_OUT);
  #shuttingDown = false;
  #callbackConsumed = false;
  #shutdownPromise: Promise<void> | null = null;
  #shutdownDeadlineAtMs: number | null = null;

  constructor(options: MockCloudAccountServiceOptions = {}) {
    this.#stateFilePath = options.stateFilePath;
    this.#shutdownTimeoutMs = Number.isSafeInteger(options.shutdownTimeoutMs) && options.shutdownTimeoutMs !== undefined
      && options.shutdownTimeoutMs >= 0
      ? options.shutdownTimeoutMs
      : 2_000;
    this.#fileSystem = options.fileSystem ?? {
      commit: (fromPath, toPath) => renameSync(fromPath, toPath),
      mkdir: (filePath) => mkdir(dirname(filePath), { recursive: true }),
      readFile: (filePath) => readFile(filePath, "utf8"),
      remove: (filePath) => rm(filePath, { force: true }),
      writeFile: (filePath, value) => writeFile(filePath, value, "utf8"),
    };
  }

  async initialize(): Promise<CloudAccountSnapshot> {
    if (this.#shuttingDown) return this.#setUnavailable();
    if (this.#stateFilePath === undefined) return this.snapshot();
    try {
      const parsed = JSON.parse(await this.#fileSystem.readFile(this.#stateFilePath)) as unknown;
      if (this.#shuttingDown) return this.#setUnavailable();
      if (
        typeof parsed === "object" && parsed !== null
        && Object.keys(parsed).length === 2
        && (parsed as { schemaVersion?: unknown }).schemaVersion === 1
        && (parsed as { authenticated?: unknown }).authenticated === true
      ) {
        this.#state = immutableSnapshot({
          status: "offline-cached",
          profile: PROFILE,
          persistence: "memory-only",
          error: null,
        });
      } else {
        await this.#fileSystem.remove(this.#stateFilePath);
      }
    } catch (error) {
      if (!isMissingFile(error)) await this.#fileSystem.remove(this.#stateFilePath).catch(() => undefined);
    }
    if (this.#shuttingDown) return this.#setUnavailable();
    return this.snapshot();
  }

  snapshot(): CloudAccountSnapshot {
    return immutableSnapshot(this.#state);
  }

  async startLogin(): Promise<{ status: "browser-opened" | "busy" | "unavailable" }> {
    if (this.#shuttingDown) {
      this.#setUnavailable();
      return { status: "unavailable" };
    }
    if (this.#state.status === "authorizing" || this.#state.status === "authenticated") return { status: "busy" };
    this.#callbackConsumed = false;
    this.#publish({ status: "authorizing", profile: null, persistence: "memory-only", error: null });
    return { status: "browser-opened" };
  }

  handleCallback(rawUrl: string): Promise<CloudAccountSnapshot> {
    if (this.#shuttingDown || this.#state.status !== "authorizing" || this.#callbackConsumed || rawUrl !== CALLBACK_URL) {
      return Promise.resolve(this.snapshot());
    }
    this.#callbackConsumed = true;
    const operation = this.#completeCallback();
    this.#pendingCallbacks.add(operation);
    void operation.then(
      () => this.#pendingCallbacks.delete(operation),
      () => this.#pendingCallbacks.delete(operation),
    );
    return operation;
  }

  async #completeCallback(): Promise<CloudAccountSnapshot> {
    if (this.#stateFilePath !== undefined) {
      const partialPath = `${this.#stateFilePath}.partial`;
      try {
        await this.#fileSystem.mkdir(this.#stateFilePath);
        if (this.#shuttingDown) return this.snapshot();
        await this.#fileSystem.writeFile(
          partialPath,
          JSON.stringify({ schemaVersion: 1, authenticated: true }),
        );
        if (this.#shuttingDown) {
          await this.#cleanupPartialWithinShutdownDeadline(partialPath);
          return this.snapshot();
        }
        this.#fileSystem.commit(partialPath, this.#stateFilePath);
      } catch {
        if (this.#shuttingDown) {
          await this.#cleanupPartialWithinShutdownDeadline(partialPath);
          return this.snapshot();
        }
        await consumeCleanup(() => this.#fileSystem.remove(partialPath));
        // The E2E identity stays memory-only when its non-secret restart marker cannot be written.
      }
    }
    if (this.#shuttingDown) return this.snapshot();
    this.#publish({ status: "authenticated", profile: PROFILE, persistence: "memory-only", error: null });
    return this.snapshot();
  }

  async cancelLogin(): Promise<CloudAccountSnapshot> {
    if (this.#state.status === "authorizing") this.#publish(SIGNED_OUT);
    return this.snapshot();
  }

  async refresh(): Promise<CloudAccountSnapshot> {
    if (this.#shuttingDown) return this.#setUnavailable();
    if (this.#state.status === "offline-cached") {
      this.#publish({ status: "authenticated", profile: PROFILE, persistence: "memory-only", error: null });
    } else if (this.#state.status === "authenticated") {
      if (this.#stateFilePath !== undefined) await this.#fileSystem.remove(this.#stateFilePath).catch(() => undefined);
      if (this.#shuttingDown) return this.#setUnavailable();
      this.#publish({
        status: "expired",
        profile: null,
        persistence: "memory-only",
        error: "Authentication expired",
      });
    }
    return this.snapshot();
  }

  async logout(): Promise<CloudAccountSnapshot> {
    if (this.#stateFilePath !== undefined) await this.#fileSystem.remove(this.#stateFilePath).catch(() => undefined);
    if (this.#shuttingDown) return this.#setUnavailable();
    this.#publish(SIGNED_OUT);
    return this.snapshot();
  }

  subscribe(listener: (snapshot: CloudAccountSnapshot) => void): () => void {
    if (this.#shuttingDown) return () => undefined;
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  shutdown(): Promise<void> {
    if (this.#shutdownPromise !== null) return this.#shutdownPromise;
    const callbackWasPending = this.#pendingCallbacks.size > 0;
    this.#shuttingDown = true;
    this.#shutdownDeadlineAtMs = Date.now() + this.#shutdownTimeoutMs;
    this.#callbackConsumed = true;
    this.#listeners.clear();
    this.#state = immutableSnapshot(UNAVAILABLE);
    const pendingCallbacks = [...this.#pendingCallbacks];
    this.#shutdownPromise = (async () => {
      const cleanup: Promise<void>[] = [];
      if (callbackWasPending && this.#stateFilePath !== undefined) {
        cleanup.push(consumeCleanup(() => this.#fileSystem.remove(`${this.#stateFilePath}.partial`)));
      }
      await waitUntilDeadline([...pendingCallbacks, ...cleanup], this.#shutdownDeadlineAtMs!);
    })();
    return this.#shutdownPromise;
  }

  async #cleanupPartialWithinShutdownDeadline(partialPath: string): Promise<void> {
    if (this.#shutdownDeadlineAtMs !== null && Date.now() >= this.#shutdownDeadlineAtMs) return;
    const cleanup = consumeCleanup(() => this.#fileSystem.remove(partialPath));
    if (this.#shutdownDeadlineAtMs === null) {
      await cleanup;
      return;
    }
    await waitUntilDeadline([cleanup], this.#shutdownDeadlineAtMs);
  }

  #setUnavailable(): CloudAccountSnapshot {
    this.#state = immutableSnapshot(UNAVAILABLE);
    return this.snapshot();
  }

  #publish(snapshot: CloudAccountSnapshot): void {
    this.#state = immutableSnapshot(snapshot);
    for (const listener of this.#listeners) {
      try { listener(this.snapshot()); } catch { /* Listener failure cannot change E2E state. */ }
    }
  }
}

async function waitUntilDeadline(operations: readonly Promise<unknown>[], deadlineAtMs: number): Promise<void> {
  if (operations.length === 0) return;
  const settlement = Promise.allSettled(operations).then(() => undefined);
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(finish, Math.max(0, deadlineAtMs - Date.now()));
    void settlement.then(finish);
  });
}

function consumeCleanup(operation: () => Promise<void>): Promise<void> {
  try {
    return operation().then(() => undefined, () => undefined);
  } catch {
    return Promise.resolve();
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}
