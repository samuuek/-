import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { z } from "zod";

import type { CloudAccountPublicConfig } from "./cloud-account-contract";

const INVALID_CONFIGURATION_MESSAGE = "Invalid cloud account production configuration";

const cloudAccountPublicConfigSchema = z.object({
  schemaVersion: z.literal(1),
  apiBaseUrl: z.string().min(1),
  issuer: z.string().min(1),
  authorizationEndpoint: z.string().min(1),
  tokenEndpoint: z.string().min(1),
  clientId: z.string().min(1).refine((value) => value.trim() === value),
  redirectUri: z.literal("video-inspiration-radar://oauth/callback"),
}).strict();

function parseSafeHttpsUrl(value: string, requireOriginOnly: boolean): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(INVALID_CONFIGURATION_MESSAGE);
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
    || (requireOriginOnly && url.pathname !== "/")
  ) {
    throw new Error(INVALID_CONFIGURATION_MESSAGE);
  }

  return url;
}

export function parseCloudAccountProductionConfig(value: unknown): CloudAccountPublicConfig {
  const parsed = cloudAccountPublicConfigSchema.safeParse(value);
  if (!parsed.success) throw new Error(INVALID_CONFIGURATION_MESSAGE);

  parseSafeHttpsUrl(parsed.data.apiBaseUrl, true);
  const issuer = parseSafeHttpsUrl(parsed.data.issuer, true);
  const authorizationEndpoint = parseSafeHttpsUrl(parsed.data.authorizationEndpoint, false);
  const tokenEndpoint = parseSafeHttpsUrl(parsed.data.tokenEndpoint, false);

  if (
    authorizationEndpoint.hostname !== issuer.hostname
    || tokenEndpoint.hostname !== issuer.hostname
    || authorizationEndpoint.pathname === "/"
    || tokenEndpoint.pathname === "/"
  ) {
    throw new Error(INVALID_CONFIGURATION_MESSAGE);
  }

  return Object.freeze({ ...parsed.data });
}

export function loadCloudAccountProductionConfig(): CloudAccountPublicConfig {
  try {
    const rawConfig = readFileSync(path.join(__dirname, "cloud-account-production.json"), "utf8");
    return parseCloudAccountProductionConfig(JSON.parse(rawConfig) as unknown);
  } catch {
    throw new Error(INVALID_CONFIGURATION_MESSAGE);
  }
}
