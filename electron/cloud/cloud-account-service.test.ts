import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CloudAccountProfile, CloudAccountPublicConfig } from "./cloud-account-contract";
import { CloudAccountService } from "./cloud-account-service";
import { CloudHttpClientError, type OAuthTokens } from "./cloud-http-client";
import { CloudTokenStore } from "./cloud-token-store";

const config: CloudAccountPublicConfig = {
  schemaVersion: 1,
  apiBaseUrl: "https://cloud.example.com",
  issuer: "https://accounts.example.com",
  authorizationEndpoint: "https://accounts.example.com/oauth/authorize",
  tokenEndpoint: "https://accounts.example.com/oauth/token",
  clientId: "client_public_123",
  redirectUri: "video-inspiration-radar://oauth/callback",
};

const profile: CloudAccountProfile = {
  id: "user_123",
  displayName: "王小明",
  maskedEmail: "x***g@example.com",
  plan: "free",
  capabilities: ["cloudAccountV1"],
  updatedAt: "2026-08-18T00:00:00.000Z",
};

const tokens: OAuthTokens = {
  accessToken: "secret-access-token",
  refreshToken: "secret-refresh-token",
  expiresInSeconds: 3600,
  tokenType: "Bearer",
};

const directories: string[] = [];

function encryption(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value: string) => Buffer.from([...Buffer.from(value, "utf8")].map((byte) => byte ^ 0xa5)),
    decryptString: (value: Buffer) => Buffer.from(value.map((byte) => byte ^ 0xa5)).toString("utf8"),
  };
}

async function tokenStore(available = true) {
  const directory = await mkdtemp(join(tmpdir(), "cloud-account-service-"));
  directories.push(directory);
  const filePath = join(directory, "cloud-account.bin");
  return { filePath, store: new CloudTokenStore({ filePath, safeStorage: encryption(available) }) };
}

function httpClient(overrides: Partial<{
  exchangeCode(input: { code: string; verifier: string; signal: AbortSignal }): Promise<OAuthTokens>;
  refresh(input: { refreshToken: string; signal: AbortSignal }): Promise<OAuthTokens>;
  revoke(input: { accessToken: string; refreshToken: string; signal: AbortSignal }): Promise<void>;
  getProfile(input: { accessToken: string; signal: AbortSignal }): Promise<CloudAccountProfile>;
}> = {}) {
  return {
    exchangeCode: vi.fn(async () => tokens),
    refresh: vi.fn(async () => ({ ...tokens, refreshToken: "rotated-refresh-token" })),
    revoke: vi.fn(async () => undefined),
    getProfile: vi.fn(async () => profile),
    ...overrides,
  };
}

async function harness(options: {
  encrypted?: boolean;
  http?: ReturnType<typeof httpClient>;
  openBrowser?: (url: string) => Promise<void>;
  nowMs?: () => number;
  shutdownDrainTimeoutMs?: number;
} = {}) {
  const persisted = await tokenStore(options.encrypted ?? true);
  const opened: string[] = [];
  let randomValue = 0;
  const client = options.http ?? httpClient();
  const service = new CloudAccountService({
    config,
    httpClient: client,
    tokenStore: persisted.store,
    openBrowser: options.openBrowser ?? (async (url) => { opened.push(url); }),
    randomBytes: (size) => Buffer.alloc(size, ++randomValue),
    nowMs: options.nowMs ?? (() => Date.parse("2026-08-18T00:00:00.000Z")),
    shutdownDrainTimeoutMs: options.shutdownDrainTimeoutMs,
  });
  return { ...persisted, service, client, opened };
}

async function callback(service: CloudAccountService, opened: string[]) {
  await service.startLogin();
  const authorization = new URL(opened[0]!);
  return service.handleCallback(
    `video-inspiration-radar://oauth/callback?code=authorization-code&state=${authorization.searchParams.get("state")}`,
  );
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("CloudAccountService login", () => {
  it("starts from the exact signed-out snapshot and publishes frozen clones", async () => {
    const { service } = await harness();
    expect(service.snapshot()).toEqual({
      status: "signed-out",
      profile: null,
      persistence: "encrypted",
      error: null,
    });
    expect(Object.isFrozen(service.snapshot())).toBe(true);
    expect(service.snapshot()).not.toBe(service.snapshot());
  });

  it("opens one PKCE login and reports busy until it is cancelled", async () => {
    const { service, opened } = await harness();

    await expect(service.startLogin()).resolves.toEqual({ status: "browser-opened" });
    await expect(service.startLogin()).resolves.toEqual({ status: "busy" });
    expect(new URL(opened[0]!).searchParams.get("code_challenge_method")).toBe("S256");
    await expect(service.cancelLogin()).resolves.toMatchObject({ status: "signed-out", error: null });
  });

  it("invalidates an expired authorization transaction and opens a fresh login", async () => {
    let nowMs = Date.parse("2026-08-18T00:00:00.000Z");
    const { service, opened } = await harness({ nowMs: () => nowMs });
    await expect(service.startLogin()).resolves.toEqual({ status: "browser-opened" });

    nowMs += 5 * 60 * 1_000;

    await expect(service.startLogin()).resolves.toEqual({ status: "browser-opened" });
    expect(opened).toHaveLength(2);
    expect(new URL(opened[0]!).searchParams.get("state"))
      .not.toBe(new URL(opened[1]!).searchParams.get("state"));
  });

  it("sanitizes a throwing clock without mutating account state", async () => {
    const { service, opened } = await harness({
      nowMs: () => { throw new Error("clock failed secret-refresh-token"); },
    });
    const before = service.snapshot();

    await expect(service.startLogin()).resolves.toEqual({ status: "unavailable" });

    expect(service.snapshot()).toEqual(before);
    expect(opened).toEqual([]);
    expect(JSON.stringify(service.snapshot())).not.toContain("secret-refresh-token");
  });

  it("accepts one valid callback, fetches a profile, and persists only the refresh session", async () => {
    const { service, opened, store } = await harness();

    await expect(callback(service, opened)).resolves.toEqual({
      status: "authenticated",
      profile,
      persistence: "encrypted",
      error: null,
    });
    await expect(store.load()).resolves.toEqual({ schemaVersion: 1, refreshToken: "secret-refresh-token", profile });
    await expect(service.handleCallback("video-inspiration-radar://oauth/callback?code=again&state=again"))
      .resolves.toMatchObject({ status: "authenticated", error: "Cloud sign-in is unavailable" });
  });

  it("ignores a stale callback without cancelling the latest login", async () => {
    const { service, opened, client } = await harness();
    await service.startLogin();
    const staleState = new URL(opened[0]!).searchParams.get("state");
    await service.cancelLogin();
    await service.startLogin();
    const currentState = new URL(opened[1]!).searchParams.get("state");

    const staleResult = await service.handleCallback(
      `video-inspiration-radar://oauth/callback?code=stale-secret-code&state=${staleState}`,
    );

    expect(staleResult).toMatchObject({ status: "authorizing", error: null });
    expect(JSON.stringify(staleResult)).not.toContain("stale-secret-code");
    expect(JSON.stringify(staleResult)).not.toContain(staleState);
    expect(client.exchangeCode).not.toHaveBeenCalled();

    await expect(service.handleCallback(
      `video-inspiration-radar://oauth/callback?code=current-code&state=${currentState}`,
    )).resolves.toMatchObject({ status: "authenticated", error: null });
    expect(client.exchangeCode).toHaveBeenCalledOnce();
    expect(client.exchangeCode).toHaveBeenCalledWith(expect.objectContaining({
      code: "current-code",
      verifier: expect.any(String),
    }));
  });

  it.each([
    ["exchange", { exchangeCode: async () => { throw new CloudHttpClientError("unavailable"); } }, "Cloud token service is unavailable"],
    ["profile unavailable", { getProfile: async () => { throw new CloudHttpClientError("unavailable"); } }, "Cloud profile service is unavailable"],
    ["profile invalid", { getProfile: async () => { throw new CloudHttpClientError("invalid-response"); } }, "Cloud sign-in could not be completed"],
  ] as const)("sanitizes a %s failure and does not retain credentials", async (_name, override, expectedError) => {
    const { service, opened, store } = await harness({ http: httpClient(override) });

    const result = await callback(service, opened);

    expect(result).toMatchObject({ status: "unavailable", profile: null, error: expectedError });
    expect(JSON.stringify(result)).not.toContain("secret-");
    await expect(store.load()).resolves.toBeNull();
  });

  it("keeps an authenticated session in memory when secure persistence is unavailable", async () => {
    const { service, opened, filePath } = await harness({ encrypted: false });

    await expect(callback(service, opened)).resolves.toMatchObject({
      status: "authenticated",
      persistence: "memory-only",
    });
    await expect(readdir(join(filePath, ".."))).resolves.toEqual([]);
  });

  it("does not report authenticated memory-only when stale-state invalidation fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cloud-account-service-"));
    directories.push(directory);
    const store = new CloudTokenStore({
      filePath: join(directory, "cloud-account.bin"),
      safeStorage: encryption(),
      fileSystem: {
        writeFile: async () => { throw new Error("write failed secret-refresh-token"); },
        rm: async () => { throw new Error("delete failed secret-refresh-token"); },
      },
    });
    const opened: string[] = [];
    let randomValue = 0;
    const service = new CloudAccountService({
      config, httpClient: httpClient(), tokenStore: store,
      openBrowser: async (url) => { opened.push(url); },
      randomBytes: (size) => Buffer.alloc(size, ++randomValue),
      nowMs: () => Date.parse("2026-08-18T00:00:00.000Z"),
    });

    const result = await callback(service, opened);

    expect(result).toEqual({
      status: "unavailable", profile: null, persistence: "encrypted", error: "Cloud sign-in could not be completed",
    });
    expect(JSON.stringify(result)).not.toContain("secret-refresh-token");
  });

  it.each(["exchange", "profile"] as const)(
    "preserves a cached session as offline-cached after a re-login %s network failure",
    async (failure) => {
      const { service, opened, client, store } = await harness();
      await callback(service, opened);
      if (failure === "exchange") {
        vi.mocked(client.exchangeCode).mockRejectedValueOnce(new CloudHttpClientError("unavailable"));
      } else {
        vi.mocked(client.getProfile).mockRejectedValueOnce(new CloudHttpClientError("timeout"));
      }
      await service.startLogin();
      const authorization = new URL(opened.at(-1)!);

      const result = await service.handleCallback(
        `video-inspiration-radar://oauth/callback?code=new-secret-code&state=${authorization.searchParams.get("state")}`,
      );

      expect(result).toEqual({
        status: "offline-cached",
        profile,
        persistence: "encrypted",
        error: "Cloud service is unavailable",
      });
      expect(JSON.stringify(result)).not.toContain("new-secret-code");
      await expect(store.load()).resolves.toEqual({ schemaVersion: 1, refreshToken: "secret-refresh-token", profile });
    },
  );
});

describe("CloudAccountService refresh and logout", () => {
  it("refreshes a persisted session during initialize and saves refresh-token rotation", async () => {
    const persisted = await tokenStore();
    await persisted.store.save({ schemaVersion: 1, refreshToken: "old-refresh-token", profile });
    const client = httpClient();
    const service = new CloudAccountService({
      config,
      httpClient: client,
      tokenStore: persisted.store,
      openBrowser: async () => undefined,
      randomBytes: (size) => Buffer.alloc(size, 1),
      nowMs: () => Date.parse("2026-08-18T00:00:00.000Z"),
    });

    await expect(service.initialize()).resolves.toMatchObject({ status: "authenticated", profile });
    await expect(persisted.store.load()).resolves.toEqual({
      schemaVersion: 1,
      refreshToken: "rotated-refresh-token",
      profile,
    });
  });

  it("preserves only a cached profile as offline-cached after a network refresh failure", async () => {
    const persisted = await tokenStore();
    await persisted.store.save({ schemaVersion: 1, refreshToken: "old-refresh-token", profile });
    const client = httpClient({ refresh: async () => { throw new CloudHttpClientError("unavailable"); } });
    const service = new CloudAccountService({
      config, httpClient: client, tokenStore: persisted.store,
      openBrowser: async () => undefined, randomBytes: (size) => Buffer.alloc(size), nowMs: () => 1,
    });

    await expect(service.initialize()).resolves.toEqual({
      status: "offline-cached",
      profile,
      persistence: "encrypted",
      error: "Cloud service is unavailable",
    });
  });

  it("expires an invalid refresh and physically clears persisted credentials", async () => {
    const persisted = await tokenStore();
    await persisted.store.save({ schemaVersion: 1, refreshToken: "invalid-refresh-token", profile });
    const client = httpClient({ refresh: async () => { throw new CloudHttpClientError("unauthorized"); } });
    const service = new CloudAccountService({
      config, httpClient: client, tokenStore: persisted.store,
      openBrowser: async () => undefined, randomBytes: (size) => Buffer.alloc(size), nowMs: () => 1,
    });

    await expect(service.initialize()).resolves.toMatchObject({ status: "expired", profile: null });
    await expect(readdir(join(persisted.filePath, ".."))).resolves.toEqual([]);
  });

  it.each([
    ["invalid response", new CloudHttpClientError("invalid-response")],
    ["unexpected failure", new Error("unexpected secret-refresh-token failure")],
  ] as const)("preserves persisted credentials without reporting expired after an %s", async (_name, failure) => {
    const persisted = await tokenStore();
    const saved = { schemaVersion: 1 as const, refreshToken: "old-refresh-token", profile };
    await persisted.store.save(saved);
    const client = httpClient({ refresh: async () => { throw failure; } });
    const service = new CloudAccountService({
      config, httpClient: client, tokenStore: persisted.store,
      openBrowser: async () => undefined, randomBytes: (size) => Buffer.alloc(size), nowMs: () => 1,
    });

    const result = await service.initialize();

    expect(result).toEqual({
      status: "unavailable",
      profile,
      persistence: "encrypted",
      error: "Cloud sign-in could not be completed",
    });
    expect(JSON.stringify(result)).not.toContain("secret-refresh-token");
    await expect(persisted.store.load()).resolves.toEqual(saved);
  });

  it("revokes best-effort and always clears local credentials on logout", async () => {
    let revoked = false;
    const client = httpClient({ revoke: async () => { revoked = true; throw new CloudHttpClientError("unavailable"); } });
    const { service, opened, store } = await harness({ http: client });
    await callback(service, opened);

    await expect(service.logout()).resolves.toEqual({
      status: "signed-out", profile: null, persistence: "encrypted", error: null,
    });
    expect(revoked).toBe(true);
    await expect(store.load()).resolves.toBeNull();
  });

  it("refreshes an offline-cached session to revoke it before clearing logout state", async () => {
    const persisted = await tokenStore();
    await persisted.store.save({ schemaVersion: 1, refreshToken: "old-refresh-token", profile });
    const client = httpClient();
    vi.mocked(client.refresh).mockRejectedValueOnce(new CloudHttpClientError("unavailable"));
    const service = new CloudAccountService({
      config, httpClient: client, tokenStore: persisted.store,
      openBrowser: async () => undefined, randomBytes: (size) => Buffer.alloc(size), nowMs: () => 1,
    });
    await expect(service.initialize()).resolves.toMatchObject({ status: "offline-cached" });

    await expect(service.logout()).resolves.toMatchObject({ status: "signed-out", profile: null });

    expect(client.revoke).toHaveBeenCalledWith({
      accessToken: "secret-access-token",
      refreshToken: "rotated-refresh-token",
      signal: expect.any(AbortSignal),
    });
    await expect(persisted.store.load()).resolves.toBeNull();
  });

  it("still clears an offline-cached logout when access-token reacquisition is unavailable", async () => {
    const persisted = await tokenStore();
    await persisted.store.save({ schemaVersion: 1, refreshToken: "old-refresh-token", profile });
    const client = httpClient();
    vi.mocked(client.refresh).mockRejectedValue(new CloudHttpClientError("unavailable"));
    const service = new CloudAccountService({
      config, httpClient: client, tokenStore: persisted.store,
      openBrowser: async () => undefined, randomBytes: (size) => Buffer.alloc(size), nowMs: () => 1,
    });
    await expect(service.initialize()).resolves.toMatchObject({ status: "offline-cached" });

    const result = await service.logout();

    expect(result).toEqual({ status: "signed-out", profile: null, persistence: "encrypted", error: null });
    expect(client.revoke).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("old-refresh-token");
    await expect(persisted.store.load()).resolves.toBeNull();
  });
});

describe("CloudAccountService lifecycle", () => {
  it("aborts and drains active work during shutdown, then rejects new work", async () => {
    let requestAborted = false;
    const client = httpClient({
      exchangeCode: ({ signal }) => new Promise<OAuthTokens>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          requestAborted = true;
          reject(new CloudHttpClientError("aborted"));
        }, { once: true });
      }),
    });
    const { service, opened } = await harness({ http: client });
    await service.startLogin();
    const url = new URL(opened[0]!);
    const pending = service.handleCallback(
      `video-inspiration-radar://oauth/callback?code=code&state=${url.searchParams.get("state")}`,
    );
    await Promise.resolve();

    await service.shutdown();

    expect(requestAborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ status: "signed-out" });
    await expect(service.refresh()).rejects.toThrow("Cloud account service is shut down");
  });

  it("publishes progress snapshots that are frozen, sanitized, and stop after unsubscribe", async () => {
    const { service, opened } = await harness();
    const events: unknown[] = [];
    const unsubscribe = service.subscribe((snapshot) => events.push(snapshot));

    await callback(service, opened);
    unsubscribe();
    await service.logout();

    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => Object.isFrozen(event))).toBe(true);
    expect(JSON.stringify(events)).not.toContain("secret-access-token");
    expect(JSON.stringify(events)).not.toContain("secret-refresh-token");
    expect(events.at(-1)).toMatchObject({ status: "authenticated" });
  });

  it("returns at the absolute drain deadline and consumes a non-cooperative HTTP rejection", async () => {
    vi.useFakeTimers();
    let requestStarted = false;
    let rejectRequest!: (reason: unknown) => void;
    const client = httpClient({
      exchangeCode: () => {
        requestStarted = true;
        return new Promise<OAuthTokens>((_resolve, reject) => { rejectRequest = reject; });
      },
    });
    const { service, opened } = await harness({ http: client, shutdownDrainTimeoutMs: 2_000 });
    await service.startLogin();
    const authorization = new URL(opened[0]!);
    const pending = service.handleCallback(
      `video-inspiration-radar://oauth/callback?code=late-secret-code&state=${authorization.searchParams.get("state")}`,
    );
    await Promise.resolve();
    expect(requestStarted).toBe(true);
    let shutdownFinished = false;
    const shutdown = service.shutdown().then(() => { shutdownFinished = true; });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(shutdownFinished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await shutdown;

    expect(shutdownFinished).toBe(true);
    expect(service.snapshot()).toMatchObject({ status: "signed-out", profile: null });
    expect(vi.getTimerCount()).toBe(0);
    rejectRequest(new Error("late rejection with late-secret-code"));
    await expect(pending).resolves.toMatchObject({ status: "signed-out", profile: null });
    expect(service.snapshot()).toMatchObject({ status: "signed-out", profile: null });
  });

  it("returns at the drain deadline when the browser opener ignores abort and ignores its late rejection", async () => {
    vi.useFakeTimers();
    let browserStarted = false;
    let rejectBrowser!: (reason: unknown) => void;
    const openBrowser = () => {
      browserStarted = true;
      return new Promise<void>((_resolve, reject) => { rejectBrowser = reject; });
    };
    const { service } = await harness({ openBrowser, shutdownDrainTimeoutMs: 2_000 });
    const login = service.startLogin();
    await Promise.resolve();
    expect(browserStarted).toBe(true);

    const shutdown = service.shutdown();
    await vi.advanceTimersByTimeAsync(2_000);
    await shutdown;

    expect(service.snapshot()).toMatchObject({ status: "signed-out", profile: null });
    rejectBrowser(new Error("late browser rejection secret-state"));
    await expect(login).resolves.toEqual({ status: "unavailable" });
    expect(service.snapshot()).toMatchObject({ status: "signed-out", profile: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("wipes a memory-only refresh record synchronously during shutdown", async () => {
    const { service, opened, store } = await harness({ encrypted: false });
    await callback(service, opened);
    await expect(store.load()).resolves.toMatchObject({ refreshToken: "secret-refresh-token" });

    const shutdown = service.shutdown();

    await expect(store.load()).resolves.toBeNull();
    await shutdown;
    await expect(store.load()).resolves.toBeNull();
  });

  it("gates a deferred persist before rename when shutdown begins", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cloud-account-service-"));
    directories.push(directory);
    const filePath = join(directory, "cloud-account.bin");
    let releaseWrite!: () => void;
    let markWriteStarted!: () => void;
    const writeRelease = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve; });
    const store = new CloudTokenStore({
      filePath,
      safeStorage: encryption(),
      fileSystem: {
        writeFile: async (target, data) => {
          markWriteStarted();
          await writeRelease;
          await writeFile(target, data);
        },
      },
    });
    const opened: string[] = [];
    let randomValue = 0;
    const service = new CloudAccountService({
      config, httpClient: httpClient(), tokenStore: store,
      openBrowser: async (url) => { opened.push(url); },
      randomBytes: (size) => Buffer.alloc(size, ++randomValue),
      nowMs: () => Date.parse("2026-08-18T00:00:00.000Z"),
    });
    await service.startLogin();
    const authorization = new URL(opened[0]!);
    const pending = service.handleCallback(
      `video-inspiration-radar://oauth/callback?code=secret-code&state=${authorization.searchParams.get("state")}`,
    );
    const pendingResult = expect(pending).resolves.toMatchObject({ status: "signed-out", profile: null });
    await writeStarted;

    const shutdown = service.shutdown();
    releaseWrite();

    await shutdown;
    await pendingResult;
    await expect(readdir(directory)).resolves.toEqual([]);
    expect(service.snapshot()).toMatchObject({ status: "signed-out", profile: null });
  });

  it("cannot commit or publish a replacement when shutdown starts at the final-commit boundary", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cloud-account-service-"));
    directories.push(directory);
    const filePath = join(directory, "cloud-account.bin");
    const crypto = encryption();
    let armShutdown = false;
    let shutdown!: Promise<void>;
    let service!: CloudAccountService;
    const store = new CloudTokenStore({
      filePath,
      safeStorage: crypto,
      fileSystem: {
        commitSync: (source, target, canCommit) => {
          if (armShutdown) shutdown = service.shutdown();
          if (!canCommit()) return false;
          renameSync(source, target);
          return true;
        },
      },
    });
    const client = httpClient();
    const opened: string[] = [];
    let randomValue = 0;
    service = new CloudAccountService({
      config, httpClient: client, tokenStore: store,
      openBrowser: async (url) => { opened.push(url); },
      randomBytes: (size) => Buffer.alloc(size, ++randomValue),
      nowMs: () => Date.parse("2026-08-18T00:00:00.000Z"),
    });
    await callback(service, opened);
    vi.mocked(client.exchangeCode).mockResolvedValueOnce({
      ...tokens,
      accessToken: "replacement-access-token",
      refreshToken: "replacement-refresh-token",
    });
    const events: unknown[] = [];
    service.subscribe((snapshot) => events.push(snapshot));
    await service.startLogin();
    const authorization = new URL(opened.at(-1)!);
    armShutdown = true;

    const result = await service.handleCallback(
      `video-inspiration-radar://oauth/callback?code=replacement-code&state=${authorization.searchParams.get("state")}`,
    );
    await shutdown;

    expect(result).toMatchObject({ status: "signed-out", profile: null });
    expect(service.snapshot()).toMatchObject({ status: "signed-out", profile: null });
    expect(JSON.stringify(events)).not.toContain("replacement-access-token");
    expect(JSON.stringify(events)).not.toContain("replacement-refresh-token");
    const restarted = new CloudTokenStore({ filePath, safeStorage: crypto });
    await expect(restarted.load()).resolves.toEqual({
      schemaVersion: 1,
      refreshToken: "secret-refresh-token",
      profile,
    });
    await expect(readdir(directory)).resolves.toEqual(["cloud-account.bin"]);
  });

  it("disposes the in-memory session on shutdown without deleting restart credentials", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cloud-account-service-"));
    directories.push(directory);
    const filePath = join(directory, "cloud-account.bin");
    const crypto = encryption();
    const store = new CloudTokenStore({ filePath, safeStorage: crypto });
    await store.save({ schemaVersion: 1, refreshToken: "restart-refresh-token", profile });
    const service = new CloudAccountService({
      config, httpClient: httpClient(), tokenStore: store,
      openBrowser: async () => undefined, randomBytes: (size) => Buffer.alloc(size), nowMs: () => 1,
    });
    await expect(service.initialize()).resolves.toMatchObject({ status: "authenticated" });

    await service.shutdown();

    expect(service.snapshot()).toEqual({
      status: "signed-out", profile: null, persistence: "encrypted", error: null,
    });
    await expect(readdir(directory)).resolves.toEqual(["cloud-account.bin"]);
    const restartedStore = new CloudTokenStore({ filePath, safeStorage: crypto });
    const restarted = new CloudAccountService({
      config, httpClient: httpClient(), tokenStore: restartedStore,
      openBrowser: async () => undefined, randomBytes: (size) => Buffer.alloc(size), nowMs: () => 1,
    });
    await expect(restarted.initialize()).resolves.toMatchObject({ status: "authenticated", profile });
    await restarted.shutdown();
  });
});
