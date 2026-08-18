import { mkdtemp, readdir, rm } from "node:fs/promises";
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
    nowMs: () => Date.parse("2026-08-18T00:00:00.000Z"),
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

  it("consumes a mismatched callback without reflecting state or code", async () => {
    const { service } = await harness();
    await service.startLogin();

    const result = await service.handleCallback(
      "video-inspiration-radar://oauth/callback?code=secret-code&state=secret-wrong-state",
    );

    expect(result).toMatchObject({ status: "signed-out", error: "Cloud sign-in could not be completed" });
    expect(JSON.stringify(result)).not.toContain("secret-code");
    expect(JSON.stringify(result)).not.toContain("secret-wrong-state");
    await expect(service.handleCallback("video-inspiration-radar://oauth/callback?code=x&state=y"))
      .resolves.toMatchObject({ error: "Cloud sign-in is unavailable" });
  });

  it.each([
    ["exchange", { exchangeCode: async () => { throw new CloudHttpClientError("unavailable"); } }],
    ["profile", { getProfile: async () => { throw new CloudHttpClientError("invalid-response"); } }],
  ] as const)("sanitizes a %s failure and does not retain credentials", async (_name, override) => {
    const { service, opened, store } = await harness({ http: httpClient(override) });

    const result = await callback(service, opened);

    expect(result).toMatchObject({ status: "unavailable", profile: null, error: "Cloud sign-in could not be completed" });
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
});
