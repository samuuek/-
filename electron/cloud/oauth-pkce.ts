import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { CloudAccountPublicConfig } from "./cloud-account-contract";

const TRANSACTION_LIFETIME_MS = 5 * 60 * 1_000;
const RANDOM_VALUE_BYTES = 32;

export interface OAuthTransaction {
  id: string;
  verifier: string;
  challenge: string;
  state: string;
  nonce: string;
  createdAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
}

export class UnsafeOAuthEndpointError extends Error {
  override readonly name = "UnsafeOAuthEndpointError";

  constructor() {
    super("OAuth endpoint configuration is unsafe");
  }
}

export class OAuthCallbackStateMismatchError extends Error {
  override readonly name = "OAuthCallbackStateMismatchError";

  constructor() {
    super("OAuth callback state is invalid");
  }
}

interface OAuthTransactionOptions {
  randomBytes(size: number): Buffer;
  nowMs(): number;
}

function randomValue(randomBytes: OAuthTransactionOptions["randomBytes"]): string {
  const value = randomBytes(RANDOM_VALUE_BYTES);
  if (!Buffer.isBuffer(value) || value.byteLength !== RANDOM_VALUE_BYTES) {
    throw new Error("OAuth randomness source returned an invalid value");
  }
  return value.toString("base64url");
}

export function createOAuthTransaction(options: OAuthTransactionOptions): OAuthTransaction {
  const createdAtMs = options.nowMs();
  if (!Number.isSafeInteger(createdAtMs) || createdAtMs < 0) {
    throw new Error("OAuth clock returned an invalid value");
  }

  const verifier = randomValue(options.randomBytes);
  return {
    id: randomValue(options.randomBytes),
    verifier,
    challenge: createHash("sha256").update(verifier, "ascii").digest("base64url"),
    state: randomValue(options.randomBytes),
    nonce: randomValue(options.randomBytes),
    createdAtMs,
    expiresAtMs: createdAtMs + TRANSACTION_LIFETIME_MS,
    consumed: false,
  };
}

export function buildAuthorizationUrl(
  config: CloudAccountPublicConfig,
  transaction: OAuthTransaction,
): string {
  let issuer: URL;
  let url: URL;
  try {
    issuer = new URL(config.issuer);
    url = new URL(config.authorizationEndpoint);
  } catch {
    throw new UnsafeOAuthEndpointError();
  }
  const isUnsafe = (value: URL) => value.protocol !== "https:"
    || value.username !== ""
    || value.password !== ""
    || value.port !== ""
    || isIP(value.hostname.replace(/^\[|\]$/g, "")) !== 0
    || value.search !== ""
    || value.hash !== "";
  if (
    isUnsafe(issuer)
    || isUnsafe(url)
    || url.hostname !== issuer.hostname
    || url.pathname === "/"
    || config.clientId.length === 0
    || config.redirectUri !== "video-inspiration-radar://oauth/callback"
  ) {
    throw new UnsafeOAuthEndpointError();
  }
  url.search = new URLSearchParams([
    ["response_type", "code"],
    ["client_id", config.clientId],
    ["redirect_uri", config.redirectUri],
    ["scope", "openid profile email"],
    ["state", transaction.state],
    ["nonce", transaction.nonce],
    ["code_challenge", transaction.challenge],
    ["code_challenge_method", "S256"],
  ]).toString();
  return url.toString();
}

function hasExactCallbackShape(url: URL): boolean {
  const keys = [...url.searchParams.keys()];
  const issuerCount = url.searchParams.getAll("iss").length;
  return url.protocol === "video-inspiration-radar:"
    && url.hostname === "oauth"
    && url.pathname === "/callback"
    && url.username === ""
    && url.password === ""
    && url.port === ""
    && url.hash === ""
    && (keys.length === 2 || keys.length === 3)
    && keys.every((key) => key === "code" || key === "state" || key === "iss")
    && url.searchParams.getAll("code").length === 1
    && url.searchParams.getAll("state").length === 1
    && issuerCount <= 1
    && url.searchParams.get("code") !== ""
    && url.searchParams.get("state") !== ""
    && (issuerCount === 0 || url.searchParams.get("iss") !== "");
}

function statesMatch(actual: string, expected: string): boolean {
  const actualDigest = createHash("sha256").update(actual, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

export function parseOAuthCallback(
  rawUrl: string,
  transaction: OAuthTransaction,
  nowMs: number,
  expectedIssuer?: string,
): { code: string } {
  if (transaction.consumed || nowMs < transaction.createdAtMs || nowMs >= transaction.expiresAtMs) {
    throw new Error("OAuth transaction is unavailable");
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("OAuth callback is invalid");
  }
  if (!hasExactCallbackShape(url)) {
    throw new Error("OAuth callback is invalid");
  }

  const issuer = url.searchParams.get("iss");
  if (issuer !== null && issuer !== expectedIssuer) {
    throw new Error("OAuth callback issuer is invalid");
  }

  const state = url.searchParams.get("state")!;
  if (!statesMatch(state, transaction.state)) {
    throw new OAuthCallbackStateMismatchError();
  }

  const code = url.searchParams.get("code")!;
  transaction.consumed = true;
  return { code };
}
