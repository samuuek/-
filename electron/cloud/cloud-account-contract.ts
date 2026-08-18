import { z } from "zod";

export type CloudAccountStatus =
  | "signed-out"
  | "authorizing"
  | "authenticated"
  | "offline-cached"
  | "expired"
  | "unavailable";

export const cloudAccountProfileSchema = z.object({
  id: z.string().regex(/^user_[A-Za-z0-9]+$/),
  displayName: z.string().trim().min(1).max(80),
  maskedEmail: z.string()
    .regex(/^[A-Za-z0-9*._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/)
    .max(254),
  plan: z.literal("free"),
  capabilities: z.tuple([z.literal("cloudAccountV1")]),
  updatedAt: z.string().datetime(),
}).strict();

export interface CloudAccountProfile {
  id: string;
  displayName: string;
  maskedEmail: string;
  plan: "free";
  capabilities: ["cloudAccountV1"];
  updatedAt: string;
}

export interface CloudAccountPublicConfig {
  schemaVersion: 1;
  apiBaseUrl: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  redirectUri: "video-inspiration-radar://oauth/callback";
}
