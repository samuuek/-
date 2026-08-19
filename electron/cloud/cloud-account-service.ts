import type { Buffer } from "node:buffer";

import {
  type CloudAccountProfile,
  type CloudAccountPublicConfig,
  type CloudAccountStatus,
} from "./cloud-account-contract";
import {
  CloudHttpClientError,
  type OAuthTokens,
} from "./cloud-http-client";
import {
  buildAuthorizationUrl,
  createOAuthTransaction,
  OAuthCallbackStateMismatchError,
  parseOAuthCallback,
  type OAuthTransaction,
} from "./oauth-pkce";
import {
  CloudTokenStore,
  CloudTokenStoreInvalidationError,
} from "./cloud-token-store";

export interface CloudAccountSnapshot {
  status: CloudAccountStatus;
  profile: CloudAccountProfile | null;
  persistence: "encrypted" | "memory-only";
  error: string | null;
}

interface CloudHttpClientLike {
  exchangeCode(input: { code: string; verifier: string; signal: AbortSignal }): Promise<OAuthTokens>;
  refresh(input: { refreshToken: string; signal: AbortSignal }): Promise<OAuthTokens>;
  revoke(input: { accessToken: string; refreshToken: string; signal: AbortSignal }): Promise<void>;
  getProfile(input: { accessToken: string; signal: AbortSignal }): Promise<CloudAccountProfile>;
}

interface CloudAccountServiceOptions {
  config: CloudAccountPublicConfig;
  httpClient: CloudHttpClientLike;
  tokenStore: CloudTokenStore;
  openBrowser(url: string): Promise<void>;
  randomBytes(size: number): Buffer;
  nowMs(): number;
  shutdownDrainTimeoutMs?: number;
}

const DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS = 2_000;
const SHUTDOWN_ERROR = "Cloud account service is shut down";
const SIGN_IN_ERROR = "Cloud sign-in could not be completed";
const SIGN_IN_UNAVAILABLE = "Cloud sign-in is unavailable";
const SERVICE_UNAVAILABLE = "Cloud service is unavailable";
const TOKEN_SERVICE_UNAVAILABLE = "Cloud token service is unavailable";
const PROFILE_SERVICE_UNAVAILABLE = "Cloud profile service is unavailable";
const AUTHORIZATION_EXPIRED = "Cloud authorization expired";

function immutableSnapshot(snapshot: CloudAccountSnapshot): CloudAccountSnapshot {
  const cloned = structuredClone(snapshot);
  if (cloned.profile !== null) {
    Object.freeze(cloned.profile.capabilities);
    Object.freeze(cloned.profile);
  }
  return Object.freeze(cloned);
}

function isAuthenticationRejection(error: unknown): boolean {
  return error instanceof CloudHttpClientError
    && (error.kind === "unauthorized" || error.kind === "forbidden");
}

function isNetworkFailure(error: unknown): boolean {
  return error instanceof CloudHttpClientError
    && (error.kind === "unavailable" || error.kind === "timeout" || error.kind === "rate-limited");
}

function isAbort(error: unknown): boolean {
  return error instanceof CloudHttpClientError && error.kind === "aborted";
}

export class CloudAccountService {
  readonly #config: CloudAccountPublicConfig;
  readonly #httpClient: CloudHttpClientLike;
  readonly #tokenStore: CloudTokenStore;
  readonly #openBrowser: (url: string) => Promise<void>;
  readonly #randomBytes: (size: number) => Buffer;
  readonly #nowMs: () => number;
  readonly #shutdownDrainTimeoutMs: number;
  readonly #listeners = new Set<(snapshot: CloudAccountSnapshot) => void>();
  #state: CloudAccountSnapshot;
  #transaction: OAuthTransaction | null = null;
  #accessToken: string | null = null;
  #refreshToken: string | null = null;
  #queue: Promise<void> = Promise.resolve();
  #activeController: AbortController | null = null;
  #shutdownRequested = false;
  #shutdownPromise: Promise<void> | null = null;

  constructor(options: CloudAccountServiceOptions) {
    this.#config = options.config;
    this.#httpClient = options.httpClient;
    this.#tokenStore = options.tokenStore;
    this.#openBrowser = options.openBrowser;
    this.#randomBytes = options.randomBytes;
    this.#nowMs = options.nowMs;
    this.#shutdownDrainTimeoutMs = options.shutdownDrainTimeoutMs ?? DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS;
    if (!Number.isFinite(this.#shutdownDrainTimeoutMs) || this.#shutdownDrainTimeoutMs < 0) {
      throw new Error("Cloud account shutdown deadline is invalid");
    }
    this.#state = {
      status: "signed-out",
      profile: null,
      persistence: this.#tokenStore.availability(),
      error: null,
    };
  }

  initialize(): Promise<CloudAccountSnapshot> {
    return this.#mutate(async (signal) => {
      let persisted;
      try {
        persisted = await this.#tokenStore.load();
      } catch {
        this.#clearMemory();
        return this.#publish("unavailable", null, SIGN_IN_UNAVAILABLE);
      }
      if (this.#operationStopped(signal)) return this.snapshot();
      if (persisted === null) {
        this.#clearMemory();
        return this.#publish("signed-out", null, null);
      }
      this.#refreshToken = persisted.refreshToken;
      this.#state = { ...this.#state, profile: structuredClone(persisted.profile) };
      return this.#refreshCurrent(signal);
    });
  }

  snapshot(): CloudAccountSnapshot {
    return immutableSnapshot(this.#state);
  }

  startLogin(): Promise<{ status: "browser-opened" | "busy" | "unavailable" }> {
    return this.#mutate(async () => {
      let transaction: OAuthTransaction;
      let authorizationUrl: string;
      try {
        const nowMs = this.#nowMs();
        if (this.#transaction !== null && nowMs >= this.#transaction.expiresAtMs) {
          this.#transaction = null;
        }
        if (this.#transaction !== null) return { status: "busy" };
        transaction = createOAuthTransaction({ randomBytes: this.#randomBytes, nowMs: () => nowMs });
        authorizationUrl = buildAuthorizationUrl(this.#config, transaction);
      } catch {
        return { status: "unavailable" };
      }

      this.#transaction = transaction;
      this.#publish("authorizing", this.#state.profile, null);
      try {
        await this.#openBrowser(authorizationUrl);
        if (this.#shutdownRequested) return { status: "unavailable" };
        return { status: "browser-opened" };
      } catch {
        if (this.#shutdownRequested) return { status: "unavailable" };
        this.#transaction = null;
        this.#publish("unavailable", this.#state.profile, SIGN_IN_UNAVAILABLE);
        return { status: "unavailable" };
      }
    });
  }

  handleCallback(rawUrl: string): Promise<CloudAccountSnapshot> {
    return this.#mutate(async (signal) => {
      const transaction = this.#transaction;
      if (transaction === null) {
        return this.#publish(this.#state.status, this.#state.profile, SIGN_IN_UNAVAILABLE);
      }
      let code: string;
      try {
        code = parseOAuthCallback(rawUrl, transaction, this.#nowMs(), this.#config.issuer).code;
      } catch (error) {
        if (error instanceof OAuthCallbackStateMismatchError) {
          return this.snapshot();
        }
        this.#transaction = null;
        const status = this.#refreshToken === null ? "signed-out" : this.#restingStatus();
        return this.#publish(status, this.#state.profile, SIGN_IN_ERROR);
      }
      this.#transaction = null;

      let tokens: OAuthTokens;
      try {
        tokens = await this.#httpClient.exchangeCode({ code, verifier: transaction.verifier, signal });
        this.#ensureOperationActive(signal);
      } catch (error) {
        return this.#loginFailure(error, TOKEN_SERVICE_UNAVAILABLE);
      }

      let account: CloudAccountProfile;
      try {
        account = await this.#httpClient.getProfile({ accessToken: tokens.accessToken, signal });
        this.#ensureOperationActive(signal);
      } catch (error) {
        return this.#loginFailure(error, PROFILE_SERVICE_UNAVAILABLE);
      }

      try {
        await this.#persist(tokens.refreshToken, account, signal);
        this.#ensureOperationActive(signal);
        this.#accessToken = tokens.accessToken;
        this.#refreshToken = tokens.refreshToken;
        return this.#publish("authenticated", account, null);
      } catch (error) {
        return this.#loginFailure(error);
      }
    });
  }

  cancelLogin(): Promise<CloudAccountSnapshot> {
    return this.#mutate(async () => {
      this.#transaction = null;
      return this.#publish(this.#restingStatus(), this.#state.profile, null);
    });
  }

  refresh(): Promise<CloudAccountSnapshot> {
    return this.#mutate((signal) => this.#refreshCurrent(signal));
  }

  logout(): Promise<CloudAccountSnapshot> {
    return this.#mutate(async (signal) => {
      this.#transaction = null;
      let accessToken = this.#accessToken;
      let refreshToken = this.#refreshToken;
      if (accessToken === null && refreshToken !== null) {
        try {
          const refreshed = await this.#httpClient.refresh({ refreshToken, signal });
          accessToken = refreshed.accessToken;
          refreshToken = refreshed.refreshToken;
        } catch {
          // Access-token reacquisition is best-effort during logout.
        }
      }
      if (accessToken !== null && refreshToken !== null) {
        try {
          await this.#httpClient.revoke({ accessToken, refreshToken, signal });
        } catch {
          // Revocation is deliberately best-effort; local credentials are always removed.
        }
      }
      this.#clearMemory();
      await this.#tokenStore.clear();
      this.#state.persistence = this.#tokenStore.availability();
      return this.#publish("signed-out", null, null);
    });
  }

  subscribe(listener: (snapshot: CloudAccountSnapshot) => void): () => void {
    if (this.#shutdownRequested) return () => undefined;
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  shutdown(): Promise<void> {
    if (this.#shutdownPromise !== null) return this.#shutdownPromise;
    this.#shutdownRequested = true;
    this.#transaction = null;
    this.#tokenStore.shutdown();
    this.#activeController?.abort();
    this.#clearMemory();
    this.#listeners.clear();
    this.#state = {
      status: "signed-out",
      profile: null,
      persistence: this.#state.persistence,
      error: null,
    };
    const drain = this.#queue;
    void drain.catch(() => undefined);
    this.#shutdownPromise = this.#boundedDrain(drain);
    return this.#shutdownPromise;
  }

  async #refreshCurrent(signal: AbortSignal): Promise<CloudAccountSnapshot> {
    if (this.#refreshToken === null) {
      const status = this.#state.status === "expired" ? "expired" : "signed-out";
      return this.#publish(status, status === "expired" ? null : this.#state.profile, null);
    }

    try {
      const tokens = await this.#httpClient.refresh({ refreshToken: this.#refreshToken, signal });
      this.#ensureOperationActive(signal);
      const account = await this.#httpClient.getProfile({ accessToken: tokens.accessToken, signal });
      this.#ensureOperationActive(signal);
      await this.#persist(tokens.refreshToken, account, signal);
      this.#ensureOperationActive(signal);
      this.#accessToken = tokens.accessToken;
      this.#refreshToken = tokens.refreshToken;
      return this.#publish("authenticated", account, null);
    } catch (error) {
      if (this.#shutdownRequested || (isAbort(error) && signal.aborted)) {
        this.#clearMemory();
        return this.snapshot();
      }
      if (isNetworkFailure(error) && this.#state.profile !== null) {
        this.#accessToken = null;
        return this.#publish("offline-cached", this.#state.profile, SERVICE_UNAVAILABLE);
      }
      if (isAuthenticationRejection(error)) {
        this.#clearMemory();
        await this.#clearStoreIgnoringFailure();
        return this.#publish("expired", null, AUTHORIZATION_EXPIRED);
      }
      this.#accessToken = null;
      return this.#publish("unavailable", this.#state.profile, SIGN_IN_ERROR);
    }
  }

  async #loginFailure(
    error: unknown,
    networkFailureMessage = SERVICE_UNAVAILABLE,
  ): Promise<CloudAccountSnapshot> {
    if (this.#shutdownRequested) {
      this.#clearMemory();
      return this.snapshot();
    }
    if (isAuthenticationRejection(error)) {
      this.#clearMemory();
      await this.#clearStoreIgnoringFailure();
      return this.#publish("expired", null, AUTHORIZATION_EXPIRED);
    }
    this.#accessToken = null;
    if (isNetworkFailure(error) && this.#refreshToken !== null && this.#state.profile !== null) {
      return this.#publish("offline-cached", this.#state.profile, SERVICE_UNAVAILABLE);
    }
    return this.#publish(
      "unavailable",
      this.#state.profile,
      isNetworkFailure(error) ? networkFailureMessage : SIGN_IN_ERROR,
    );
  }

  async #persist(
    refreshToken: string,
    account: CloudAccountProfile,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const result = await this.#tokenStore.save({
        schemaVersion: 1,
        refreshToken,
        profile: account,
      });
      this.#ensureOperationActive(signal);
      this.#state.persistence = result === "saved" ? "encrypted" : "memory-only";
    } catch (error) {
      this.#ensureOperationActive(signal);
      if (error instanceof CloudTokenStoreInvalidationError) throw error;
      this.#state.persistence = "memory-only";
    }
  }

  #restingStatus(): CloudAccountStatus {
    if (this.#accessToken !== null && this.#refreshToken !== null) return "authenticated";
    if (this.#refreshToken !== null && this.#state.profile !== null) return "offline-cached";
    return "signed-out";
  }

  #clearMemory(): void {
    this.#accessToken = null;
    this.#refreshToken = null;
  }

  async #clearStoreIgnoringFailure(): Promise<void> {
    try {
      await this.#tokenStore.clear();
    } catch {
      // The token store already sanitizes failures; state still fails closed in memory.
    }
  }

  #operationStopped(signal: AbortSignal): boolean {
    return this.#shutdownRequested || signal.aborted;
  }

  #ensureOperationActive(signal: AbortSignal): void {
    if (this.#operationStopped(signal)) throw new CloudHttpClientError("aborted");
  }

  async #boundedDrain(drain: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.#shutdownDrainTimeoutMs);
    });
    try {
      await Promise.race([drain, deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.#transaction = null;
      this.#clearMemory();
      this.#listeners.clear();
      this.#state = {
        status: "signed-out",
        profile: null,
        persistence: this.#state.persistence,
        error: null,
      };
    }
  }

  #publish(
    status: CloudAccountStatus,
    account: CloudAccountProfile | null,
    error: string | null,
  ): CloudAccountSnapshot {
    this.#state = {
      status,
      profile: account === null ? null : structuredClone(account),
      persistence: this.#state.persistence,
      error,
    };
    for (const listener of this.#listeners) {
      try {
        listener(this.snapshot());
      } catch {
        // Listener failures cannot interrupt account lifecycle cleanup.
      }
    }
    return this.snapshot();
  }

  #mutate<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#shutdownRequested) return Promise.reject(new Error(SHUTDOWN_ERROR));
    const run = async (): Promise<T> => {
      if (this.#shutdownRequested) throw new Error(SHUTDOWN_ERROR);
      const controller = new AbortController();
      this.#activeController = controller;
      try {
        return await operation(controller.signal);
      } finally {
        if (this.#activeController === controller) this.#activeController = null;
      }
    };
    const result = this.#queue.then(run, run);
    this.#queue = result.then(() => undefined, () => undefined);
    return result;
  }
}
