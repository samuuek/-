import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";

import {
  buildAuthorizationUrl,
  createOAuthTransaction,
  parseOAuthCallback,
  UnsafeOAuthEndpointError,
} from "./oauth-pkce";
import type { CloudAccountPublicConfig } from "./cloud-account-contract";

const nowMs = Date.parse("2026-08-18T00:00:00.000Z");
const rfcVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const rfcVerifierBytes = Buffer.from(rfcVerifier, "base64url");

const config: CloudAccountPublicConfig = {
  schemaVersion: 1,
  apiBaseUrl: "https://cloud.example.com",
  issuer: "https://accounts.example.com",
  authorizationEndpoint: "https://accounts.example.com/oauth/authorize",
  tokenEndpoint: "https://accounts.example.com/oauth/token",
  clientId: "client_public_123",
  redirectUri: "video-inspiration-radar://oauth/callback",
};

function transaction() {
  let call = 0;
  const fixtures = [
    rfcVerifierBytes,
    Buffer.alloc(32, 0x11),
    Buffer.alloc(32, 0x22),
    Buffer.alloc(32, 0x33),
  ];
  return createOAuthTransaction({
    randomBytes(size) {
      expect(size).toBe(32);
      return fixtures[call++]!;
    },
    nowMs: () => nowMs,
  });
}

describe("OAuth PKCE", () => {
  it("creates a 5-minute transaction with the literal RFC 7636 S256 challenge", () => {
    expect(transaction()).toEqual({
      id: "ERERERERERERERERERERERERERERERERERERERERERE",
      verifier: rfcVerifier,
      challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      state: "IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI",
      nonce: "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM",
      createdAtMs: nowMs,
      expiresAtMs: nowMs + 5 * 60 * 1_000,
      consumed: false,
    });
  });

  it("builds an authorization request with exact PKCE parameters and scopes", () => {
    const value = buildAuthorizationUrl(config, transaction());
    const url = new URL(value);

    expect(url.origin + url.pathname).toBe("https://accounts.example.com/oauth/authorize");
    expect([...url.searchParams.entries()]).toEqual([
      ["response_type", "code"],
      ["client_id", "client_public_123"],
      ["redirect_uri", "video-inspiration-radar://oauth/callback"],
      ["scope", "openid profile email"],
      ["state", "IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI"],
      ["nonce", "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM"],
      ["code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"],
      ["code_challenge_method", "S256"],
    ]);
  });

  it.each([
    "http://accounts.example.com/oauth/authorize",
    "https://user:password@accounts.example.com/oauth/authorize",
    "https://accounts.example.com:8443/oauth/authorize",
    "https://accounts.example.com/oauth/authorize?runtime=override",
    "https://accounts.example.com/oauth/authorize#fragment",
    "https://127.0.0.1/oauth/authorize",
    "https://other.example.com/oauth/authorize",
  ])("rejects an unsafe authorization endpoint: %s", (authorizationEndpoint) => {
    expect(() => buildAuthorizationUrl({ ...config, authorizationEndpoint }, transaction()))
      .toThrow(UnsafeOAuthEndpointError);
  });

  it("accepts an exact callback once and consumes it synchronously", () => {
    const tx = transaction();
    expect(parseOAuthCallback(
      `video-inspiration-radar://oauth/callback?code=authorization-code&state=${tx.state}`,
      tx,
      nowMs + 1,
    )).toEqual({ code: "authorization-code" });
    expect(tx.consumed).toBe(true);
    expect(() => parseOAuthCallback(
      `video-inspiration-radar://oauth/callback?code=authorization-code&state=${tx.state}`,
      tx,
      nowMs + 2,
    )).toThrow("OAuth transaction is unavailable");
  });

  it("accepts Clerk's authorization response issuer only when it exactly matches the configured issuer", () => {
    const tx = transaction();
    expect(parseOAuthCallback(
      `video-inspiration-radar://oauth/callback?code=authorization-code&state=${tx.state}&iss=${encodeURIComponent(config.issuer)}`,
      tx,
      nowMs + 1,
      config.issuer,
    )).toEqual({ code: "authorization-code" });

    const mismatched = transaction();
    expect(() => parseOAuthCallback(
      `video-inspiration-radar://oauth/callback?code=secret-code&state=${mismatched.state}&iss=${encodeURIComponent("https://other.example.com")}`,
      mismatched,
      nowMs + 1,
      config.issuer,
    )).toThrow("OAuth callback issuer is invalid");
    expect(mismatched.consumed).toBe(false);
  });

  it.each([
    "https://oauth/callback?code=c&state=STATE",
    "video-inspiration-radar://wrong/callback?code=c&state=STATE",
    "video-inspiration-radar://oauth/wrong?code=c&state=STATE",
    "video-inspiration-radar://user:pass@oauth/callback?code=c&state=STATE",
    "video-inspiration-radar://oauth:123/callback?code=c&state=STATE",
    "video-inspiration-radar://oauth/callback?state=STATE",
    "video-inspiration-radar://oauth/callback?code=c",
    "video-inspiration-radar://oauth/callback?code=c&code=d&state=STATE",
    "video-inspiration-radar://oauth/callback?code=c&state=STATE&state=OTHER",
    "video-inspiration-radar://oauth/callback?code=c&state=STATE#fragment",
  ])("rejects malformed callback shape without reflecting it: %s", (rawUrl) => {
    const tx = transaction();
    const sanitized = rawUrl.replaceAll("STATE", tx.state);
    try {
      parseOAuthCallback(sanitized, tx, nowMs + 1);
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain("authorization-code");
      expect((error as Error).message).not.toContain(tx.state);
      expect(tx.consumed).toBe(false);
    }
  });

  it("rejects mismatched state without consuming the transaction", () => {
    const tx = transaction();
    expect(() => parseOAuthCallback(
      "video-inspiration-radar://oauth/callback?code=secret-code&state=wrong-state",
      tx,
      nowMs + 1,
    )).toThrow("OAuth callback state is invalid");
    expect(tx.consumed).toBe(false);
  });

  it("rejects an expired transaction without consuming it", () => {
    const tx = transaction();
    expect(() => parseOAuthCallback(
      `video-inspiration-radar://oauth/callback?code=secret-code&state=${tx.state}`,
      tx,
      tx.expiresAtMs,
    )).toThrow("OAuth transaction is unavailable");
    expect(tx.consumed).toBe(false);
  });
});
