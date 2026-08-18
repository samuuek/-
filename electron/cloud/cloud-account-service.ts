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
  parseOAuthCallback,
  type OAuthTransaction,
} from "./oauth-pkce";
import { CloudTokenStore } from "./cloud-token-store";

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
}

const SHUTDOWN_ERROR = "Cloud account service is shut down";
const SIGN_IN_ERROR = "Cloud sign-in could not be completed";
const SIGN_IN_UNAVAILABLE = "Cloud sign-in is unavailable";
const SERVICE_UNAVAILABLE = "Cloud service is unavailable";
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
  readonly #listeners = new Set<(snapshot: CloudAccountSnapshot) => void>();
  #state: CloudAccountSnapshot;
  #transaction: OAuthTransaction | null = null;
  #accessToken: string | null = null;
  #refreshToken: string | null = null;
  #queue: Promise<void> = Promise.resolve();
  #activeController: AbortController | null = null;
  #shutdownRequested = false;

  constructor(options: CloudAccountServiceOptions) {
    this.#config = options.config;
    this.#httpClient = options.httpClient;
    this.#tokenStore = options.tokenStore;
    this.#openBrowser = options.openBrowser;
    this.#randomBytes = options.randomBytes;
    this.#nowMs = options.nowMs;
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
      if (this.#transaction !== null) return { status: "busy" };
      let transaction: OAuthTransaction;
      let authorizationUrl: string;
      try {
        transaction = createOAuthTransaction({ randomBytes: this.#randomBytes, nowMs: this.#nowMs });
        authorizationUrl = buildAuthorizationUrl(this.#config, transaction);
      } catch {
        this.#publish("unavailable", this.#state.profile, SIGN_IN_UNAVAILABLE);
        return { status: "unavailable" };
      }

      this.#transaction = transaction;
      this.#publish("authorizing", this.#state.profile, null);
      try {
        await this.#openBrowser(authorizationUrl);
        return { status: "browser-opened" };
      } catch {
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
      this.#transaction = null;

      let code: string;
      try {
        code = parseOAuthCallback(rawUrl, transaction, this.#nowMs()).code;
      } catch {
        const status = this.#refreshToken === null ? "signed-out" : this.#restingStatus();
        return this.#publish(status, this.#state.profile, SIGN_IN_ERROR);
      }

      try {
        const tokens = await this.#httpClient.exchangeCode({ code, verifier: transaction.verifier, signal });
        const account = await this.#httpClient.getProfile({ accessToken: tokens.accessToken, signal });
        this.#accessToken = tokens.accessToken;
        this.#refreshToken = tokens.refreshToken;
        await this.#persist(tokens.refreshToken, account);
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
      if (this.#accessToken !== null && this.#refreshToken !== null) {
        try {
          await this.#httpClient.revoke({
            accessToken: this.#accessToken,
            refreshToken: this.#refreshToken,
            signal,
          });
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

  async shutdown(): Promise<void> {
    if (this.#shutdownRequested) {
      await this.#queue;
      return;
    }
    this.#shutdownRequested = true;
    this.#transaction = null;
    this.#activeController?.abort();
    await this.#queue;
    this.#listeners.clear();
  }

  async #refreshCurrent(signal: AbortSignal): Promise<CloudAccountSnapshot> {
    if (this.#refreshToken === null) {
      const status = this.#state.status === "expired" ? "expired" : "signed-out";
      return this.#publish(status, status === "expired" ? null : this.#state.profile, null);
    }

    try {
      const tokens = await this.#httpClient.refresh({ refreshToken: this.#refreshToken, signal });
      const account = await this.#httpClient.getProfile({ accessToken: tokens.accessToken, signal });
      this.#accessToken = tokens.accessToken;
      this.#refreshToken = tokens.refreshToken;
      await this.#persist(tokens.refreshToken, account);
      return this.#publish("authenticated", account, null);
    } catch (error) {
      if (isAbort(error) && this.#shutdownRequested) {
        this.#accessToken = null;
        return this.#publish(this.#state.profile === null ? "signed-out" : "offline-cached", this.#state.profile, null);
      }
      if (isNetworkFailure(error) && this.#state.profile !== null) {
        this.#accessToken = null;
        return this.#publish("offline-cached", this.#state.profile, SERVICE_UNAVAILABLE);
      }
      this.#clearMemory();
      await this.#clearStoreIgnoringFailure();
      return this.#publish(
        isAuthenticationRejection(error) ? "expired" : "expired",
        null,
        isAuthenticationRejection(error) ? AUTHORIZATION_EXPIRED : SIGN_IN_ERROR,
      );
    }
  }

  async #loginFailure(error: unknown): Promise<CloudAccountSnapshot> {
    this.#clearMemory();
    await this.#clearStoreIgnoringFailure();
    if (isAbort(error) && this.#shutdownRequested) {
      return this.#publish("signed-out", null, null);
    }
    if (isAuthenticationRejection(error)) {
      return this.#publish("expired", null, AUTHORIZATION_EXPIRED);
    }
    return this.#publish("unavailable", null, SIGN_IN_ERROR);
  }

  async #persist(refreshToken: string, account: CloudAccountProfile): Promise<void> {
    try {
      const result = await this.#tokenStore.save({
        schemaVersion: 1,
        refreshToken,
        profile: account,
      });
      this.#state.persistence = result === "saved" ? "encrypted" : "memory-only";
    } catch {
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
