import { afterEach, describe, expect, it } from "vitest";

const fixture = {
  schemaVersion: 1,
  apiBaseUrl: "https://video-inspiration-radar-cloud.vercel.app",
  issuer: "https://clerk.example.com",
  authorizationEndpoint: "https://clerk.example.com/oauth/authorize",
  tokenEndpoint: "https://clerk.example.com/oauth/token",
  clientId: "client_public_123",
  redirectUri: "video-inspiration-radar://oauth/callback",
} as const;

const productionConfig = {
  schemaVersion: 1,
  apiBaseUrl: "https://video-inspiration-radar-cloud-765180987zgb-3076s-projects.vercel.app",
  issuer: "https://destined-oarfish-3935.clerk.accounts.dev",
  authorizationEndpoint: "https://destined-oarfish-3935.clerk.accounts.dev/oauth/authorize",
  tokenEndpoint: "https://destined-oarfish-3935.clerk.accounts.dev/oauth/token",
  clientId: "yvAmrvQzxRLgj0ai",
  redirectUri: "video-inspiration-radar://oauth/callback",
} as const;

import {
  loadCloudAccountProductionConfig,
  parseCloudAccountProductionConfig,
} from "./cloud-account-production-config";

const originalArgv = [...process.argv];
const originalEnvironment = { ...process.env };

afterEach(() => {
  process.argv.splice(0, process.argv.length, ...originalArgv);
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnvironment)) delete process.env[key];
  }
  Object.assign(process.env, originalEnvironment);
});

describe("production cloud account configuration", () => {
  it("accepts only the exact public production shape", () => {
    expect(parseCloudAccountProductionConfig(fixture)).toEqual(fixture);
    expect(() => parseCloudAccountProductionConfig({
      ...fixture,
      oauthApplicationId: "oauth_application_server_only",
    })).toThrowError("Invalid cloud account production configuration");
  });

  it("accepts the standard HTTPS port when it is written explicitly", () => {
    expect(parseCloudAccountProductionConfig({
      ...fixture,
      apiBaseUrl: "https://video-inspiration-radar-cloud.vercel.app:443",
      issuer: "https://clerk.example.com:443",
      authorizationEndpoint: "https://clerk.example.com:443/oauth/authorize",
      tokenEndpoint: "https://clerk.example.com:443/oauth/token",
    })).toEqual({
      ...fixture,
      apiBaseUrl: "https://video-inspiration-radar-cloud.vercel.app:443",
      issuer: "https://clerk.example.com:443",
      authorizationEndpoint: "https://clerk.example.com:443/oauth/authorize",
      tokenEndpoint: "https://clerk.example.com:443/oauth/token",
    });
  });

  it.each([
    ["HTTP API", { apiBaseUrl: "http://video-inspiration-radar-cloud.vercel.app" }],
    ["HTTP issuer", { issuer: "http://clerk.example.com" }],
    ["HTTP authorization endpoint", { authorizationEndpoint: "http://clerk.example.com/oauth/authorize" }],
    ["HTTP token endpoint", { tokenEndpoint: "http://clerk.example.com/oauth/token" }],
    ["IPv4 API host", { apiBaseUrl: "https://127.0.0.1" }],
    ["IPv6 issuer host", {
      issuer: "https://[2001:db8::1]",
      authorizationEndpoint: "https://[2001:db8::1]/oauth/authorize",
      tokenEndpoint: "https://[2001:db8::1]/oauth/token",
    }],
    ["API credentials", { apiBaseUrl: "https://user:password@video-inspiration-radar-cloud.vercel.app" }],
    ["issuer credentials", {
      issuer: "https://user:password@clerk.example.com",
      authorizationEndpoint: "https://user:password@clerk.example.com/oauth/authorize",
      tokenEndpoint: "https://user:password@clerk.example.com/oauth/token",
    }],
    ["non-standard API port", { apiBaseUrl: "https://video-inspiration-radar-cloud.vercel.app:8443" }],
    ["non-standard issuer port", {
      issuer: "https://clerk.example.com:8443",
      authorizationEndpoint: "https://clerk.example.com:8443/oauth/authorize",
      tokenEndpoint: "https://clerk.example.com:8443/oauth/token",
    }],
    ["API query", { apiBaseUrl: "https://video-inspiration-radar-cloud.vercel.app?tenant=other" }],
    ["issuer fragment", { issuer: "https://clerk.example.com#other" }],
    ["authorization query", { authorizationEndpoint: "https://clerk.example.com/oauth/authorize?prompt=none" }],
    ["token fragment", { tokenEndpoint: "https://clerk.example.com/oauth/token#other" }],
    ["path-bearing API base URL", { apiBaseUrl: "https://video-inspiration-radar-cloud.vercel.app/api" }],
    ["authorization endpoint on another host", { authorizationEndpoint: "https://attacker.example/oauth/authorize" }],
    ["token endpoint on another host", { tokenEndpoint: "https://attacker.example/oauth/token" }],
  ])("rejects %s", (_name, replacement) => {
    expect(() => parseCloudAccountProductionConfig({
      ...fixture,
      ...replacement,
    })).toThrowError("Invalid cloud account production configuration");
  });

  it("rejects an empty client ID and any redirect other than the registered desktop callback", () => {
    expect(() => parseCloudAccountProductionConfig({ ...fixture, clientId: "" }))
      .toThrowError("Invalid cloud account production configuration");
    expect(() => parseCloudAccountProductionConfig({
      ...fixture,
      redirectUri: "video-inspiration-radar://oauth/other",
    })).toThrowError("Invalid cloud account production configuration");
  });

  it("loads only the sibling JSON asset and ignores runtime override attempts", () => {
    process.env.CLOUD_ACCOUNT_API_BASE_URL = "https://attacker.example";
    process.env.CLERK_ISSUER = "https://attacker.example";
    process.env.CLERK_CLIENT_ID = "attacker-client";
    process.argv.push(
      "--cloud-account-api-base-url=https://attacker.example",
      "--clerk-client-id=attacker-client",
    );

    expect(loadCloudAccountProductionConfig()).toEqual(productionConfig);
  });
});
