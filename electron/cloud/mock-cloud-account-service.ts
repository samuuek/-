import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
}

export class MockCloudAccountService {
  readonly #stateFilePath: string | undefined;
  readonly #listeners = new Set<(snapshot: CloudAccountSnapshot) => void>();
  #state = immutableSnapshot(SIGNED_OUT);
  #shuttingDown = false;
  #callbackConsumed = false;

  constructor(options: MockCloudAccountServiceOptions = {}) {
    this.#stateFilePath = options.stateFilePath;
  }

  async initialize(): Promise<CloudAccountSnapshot> {
    if (this.#shuttingDown) return this.#setUnavailable();
    if (this.#stateFilePath === undefined) return this.snapshot();
    try {
      const parsed = JSON.parse(await readFile(this.#stateFilePath, "utf8")) as unknown;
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
        await rm(this.#stateFilePath, { force: true });
      }
    } catch (error) {
      if (!isMissingFile(error)) await rm(this.#stateFilePath, { force: true }).catch(() => undefined);
    }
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

  async handleCallback(rawUrl: string): Promise<CloudAccountSnapshot> {
    if (this.#shuttingDown || this.#state.status !== "authorizing" || this.#callbackConsumed || rawUrl !== CALLBACK_URL) {
      return this.snapshot();
    }
    this.#callbackConsumed = true;
    if (this.#stateFilePath !== undefined) {
      try {
        await mkdir(dirname(this.#stateFilePath), { recursive: true });
        await writeFile(this.#stateFilePath, JSON.stringify({ schemaVersion: 1, authenticated: true }), "utf8");
      } catch {
        // The E2E identity stays memory-only when its non-secret restart marker cannot be written.
      }
    }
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
      if (this.#stateFilePath !== undefined) await rm(this.#stateFilePath, { force: true }).catch(() => undefined);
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
    if (this.#stateFilePath !== undefined) await rm(this.#stateFilePath, { force: true }).catch(() => undefined);
    this.#publish(SIGNED_OUT);
    return this.snapshot();
  }

  subscribe(listener: (snapshot: CloudAccountSnapshot) => void): () => void {
    if (this.#shuttingDown) return () => undefined;
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async shutdown(): Promise<void> {
    this.#shuttingDown = true;
    this.#listeners.clear();
    this.#state = immutableSnapshot(UNAVAILABLE);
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

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}
