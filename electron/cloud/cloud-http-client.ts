import { isIP } from "node:net";
import { z } from "zod";
import {
  cloudAccountProfileSchema,
  type CloudAccountProfile,
  type CloudAccountPublicConfig,
} from "./cloud-account-contract";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 65_536;

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  tokenType: "Bearer";
}

export type CloudHttpErrorKind =
  | "aborted"
  | "timeout"
  | "invalid-response"
  | "unauthorized"
  | "forbidden"
  | "rate-limited"
  | "unavailable";

const ERROR_MESSAGES: Record<CloudHttpErrorKind, string> = {
  aborted: "Cloud request was cancelled",
  timeout: "Cloud request timed out",
  "invalid-response": "Cloud service returned an invalid response",
  unauthorized: "Cloud authorization was rejected",
  forbidden: "Cloud request was forbidden",
  "rate-limited": "Cloud service rate limit was reached",
  unavailable: "Cloud service is unavailable",
};

export class CloudHttpClientError extends Error {
  override readonly name = "CloudHttpClientError";

  constructor(readonly kind: CloudHttpErrorKind) {
    super(ERROR_MESSAGES[kind]);
  }
}

export class UnsafeCloudEndpointError extends Error {
  override readonly name = "UnsafeCloudEndpointError";

  constructor() {
    super("Cloud endpoint configuration is unsafe");
  }
}

interface CloudHttpClientOptions {
  config: CloudAccountPublicConfig;
  fetch: typeof globalThis.fetch;
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  token_type: z.string().regex(/^bearer$/i),
  id_token: z.string().min(1).optional(),
  scope: z.string().min(1).optional(),
}).strict();

const profileResponseSchema = z.object({
  schemaVersion: z.literal(1),
  account: cloudAccountProfileSchema,
}).strict();

function safeEndpoint(value: string, pathPolicy: "root" | "endpoint" | "any"): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UnsafeCloudEndpointError();
  }
  const addressHost = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:"
    || url.username !== ""
    || url.password !== ""
    || url.port !== ""
    || isIP(addressHost) !== 0
    || url.search !== ""
    || url.hash !== ""
    || (pathPolicy === "root" && url.pathname !== "/")
    || (pathPolicy === "endpoint" && url.pathname === "/")
  ) {
    throw new UnsafeCloudEndpointError();
  }
  return url;
}

function statusError(status: number): CloudHttpClientError | undefined {
  if (status === 401) return new CloudHttpClientError("unauthorized");
  if (status === 403) return new CloudHttpClientError("forbidden");
  if (status === 429) return new CloudHttpClientError("rate-limited");
  if (status >= 500 && status <= 599) return new CloudHttpClientError("unavailable");
  if (status < 200 || status > 299) return new CloudHttpClientError("invalid-response");
  return undefined;
}

function invalidResponse(): CloudHttpClientError {
  return new CloudHttpClientError("invalid-response");
}

function consumeLateRejection(promise: Promise<unknown>): void {
  void promise.catch(() => undefined);
}

export class CloudHttpClient {
  readonly #apiBaseUrl: URL;
  readonly #tokenEndpoint: URL;
  readonly #clientId: string;
  readonly #redirectUri: CloudAccountPublicConfig["redirectUri"];
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: CloudHttpClientOptions) {
    this.#apiBaseUrl = safeEndpoint(options.config.apiBaseUrl, "root");
    this.#tokenEndpoint = safeEndpoint(options.config.tokenEndpoint, "endpoint");
    const issuer = safeEndpoint(options.config.issuer, "any");
    if (
      this.#tokenEndpoint.hostname !== issuer.hostname
      || options.config.clientId.length === 0
      || options.config.redirectUri !== "video-inspiration-radar://oauth/callback"
    ) {
      throw new UnsafeCloudEndpointError();
    }
    this.#clientId = options.config.clientId;
    this.#redirectUri = options.config.redirectUri;
    this.#fetch = options.fetch;
  }

  async exchangeCode(input: {
    code: string;
    verifier: string;
    signal: AbortSignal;
  }): Promise<OAuthTokens> {
    const body = new URLSearchParams([
      ["grant_type", "authorization_code"],
      ["client_id", this.#clientId],
      ["code", input.code],
      ["redirect_uri", this.#redirectUri],
      ["code_verifier", input.verifier],
    ]).toString();
    return this.#tokenRequest(body, input.signal);
  }

  async refresh(input: { refreshToken: string; signal: AbortSignal }): Promise<OAuthTokens> {
    const body = new URLSearchParams([
      ["grant_type", "refresh_token"],
      ["client_id", this.#clientId],
      ["refresh_token", input.refreshToken],
    ]).toString();
    return this.#tokenRequest(body, input.signal);
  }

  async revoke(input: {
    accessToken: string;
    refreshToken: string;
    signal: AbortSignal;
  }): Promise<void> {
    await this.#runRequest(
      new URL("/api/v1/logout", this.#apiBaseUrl).toString(),
      {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${input.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ refreshToken: input.refreshToken }),
      },
      input.signal,
      async (response) => {
        this.#assertStatus(response, 204);
      },
    );
  }

  async getProfile(input: { accessToken: string; signal: AbortSignal }): Promise<CloudAccountProfile> {
    const response = await this.#runRequest(
      new URL("/api/v1/me", this.#apiBaseUrl).toString(),
      {
        method: "GET",
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${input.accessToken}`,
        },
      },
      input.signal,
      async (rawResponse, settle) => {
        const parsed = profileResponseSchema.safeParse(await this.#readJson(rawResponse, 200, settle));
        if (!parsed.success) throw invalidResponse();
        return parsed.data;
      },
    );
    return response.account;
  }

  async #tokenRequest(body: string, signal: AbortSignal): Promise<OAuthTokens> {
    const response = await this.#runRequest(
      this.#tokenEndpoint.toString(),
      {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
      },
      signal,
      async (rawResponse, settle) => {
        const parsed = tokenResponseSchema.safeParse(await this.#readJson(rawResponse, 200, settle));
        if (!parsed.success) throw invalidResponse();
        return parsed.data;
      },
    );
    return {
      accessToken: response.access_token,
      refreshToken: response.refresh_token,
      expiresInSeconds: response.expires_in,
      tokenType: "Bearer",
    };
  }

  async #runRequest<T>(
    url: string,
    init: RequestInit,
    callerSignal: AbortSignal,
    handleResponse: (
      response: Response,
      settle: <U>(promise: Promise<U>) => Promise<U>,
    ) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    let abortKind: "aborted" | "timeout" | undefined;
    let rejectCancellation!: (error: CloudHttpClientError) => void;
    const cancellation = new Promise<never>((_resolve, reject) => {
      rejectCancellation = reject;
    });
    const abort = (kind: "aborted" | "timeout") => {
      if (abortKind !== undefined) return;
      abortKind = kind;
      controller.abort();
      rejectCancellation(new CloudHttpClientError(kind));
    };
    const forwardCallerAbort = () => abort("aborted");
    callerSignal.addEventListener("abort", forwardCallerAbort, { once: true });
    const timer = setTimeout(() => abort("timeout"), REQUEST_TIMEOUT_MS);
    const settle = async <U>(promise: Promise<U>): Promise<U> => {
      consumeLateRejection(promise);
      return Promise.race([promise, cancellation]);
    };

    try {
      if (callerSignal.aborted) throw new CloudHttpClientError("aborted");
      const fetchPromise = Promise.resolve().then(() => this.#fetch(url, {
        ...init,
        signal: controller.signal,
      }));
      const response = await settle(fetchPromise);
      if (response.redirected || (response.status >= 300 && response.status <= 399)) {
        this.#cancelResponse(response);
        throw invalidResponse();
      }
      return await handleResponse(response, settle);
    } catch (error) {
      if (error instanceof CloudHttpClientError) throw error;
      if (abortKind !== undefined) throw new CloudHttpClientError(abortKind);
      throw new CloudHttpClientError("unavailable");
    } finally {
      clearTimeout(timer);
      callerSignal.removeEventListener("abort", forwardCallerAbort);
    }
  }

  #assertStatus(response: Response, expectedStatus: number): void {
    const mapped = statusError(response.status);
    if (mapped !== undefined) {
      this.#cancelResponse(response);
      throw mapped;
    }
    if (response.status !== expectedStatus) {
      this.#cancelResponse(response);
      throw invalidResponse();
    }
  }

  async #readJson(
    response: Response,
    expectedStatus: number,
    settle: <U>(promise: Promise<U>) => Promise<U>,
  ): Promise<unknown> {
    this.#assertStatus(response, expectedStatus);
    const contentType = response.headers.get("content-type") ?? "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      this.#cancelResponse(response);
      throw invalidResponse();
    }
    const declaredLength = response.headers.get("content-length");
    if (declaredLength !== null && Number(declaredLength) > MAX_RESPONSE_BYTES) {
      this.#cancelResponse(response);
      throw invalidResponse();
    }

    const body = response.body;
    if (body === null) throw invalidResponse();
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    try {
      while (true) {
        const result = await settle(reader.read());
        if (result.done) break;
        byteLength += result.value.byteLength;
        if (byteLength > MAX_RESPONSE_BYTES) throw invalidResponse();
        chunks.push(result.value);
      }
    } finally {
      const cancellation = reader.cancel();
      consumeLateRejection(cancellation);
    }

    const bytes = new Uint8Array(byteLength);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    } catch {
      throw invalidResponse();
    }
  }

  #cancelResponse(response: Response): void {
    if (response.body === null) return;
    const cancellation = response.body.cancel();
    consumeLateRejection(cancellation);
  }
}
