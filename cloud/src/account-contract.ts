import { z } from "zod";

export const accountPlanSchema = z.enum(["free"]);
export const accountCapabilitySchema = z.enum(["cloudAccountV1"]);
export const accountResponseV1Schema = z.object({
  schemaVersion: z.literal(1),
  account: z.object({
    id: z.string().regex(/^user_[A-Za-z0-9]+$/),
    displayName: z.string().trim().min(1).max(80),
    maskedEmail: z.string()
      .regex(/^[A-Za-z0-9*._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/)
      .max(254),
    plan: accountPlanSchema,
    capabilities: z.tuple([z.literal("cloudAccountV1")]),
    updatedAt: z.string().datetime(),
  }).strict(),
}).strict();

export type AccountResponseV1 = z.infer<typeof accountResponseV1Schema>;

export interface ClerkUserProjection {
  id: string;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  primaryEmail: string;
  privateMetadata: Record<string, unknown>;
}

function displayNameFor(user: ClerkUserProjection): string {
  const name = [user.lastName, user.firstName]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim())
    .join(" ");

  return name || user.username?.trim() || "用户";
}

function maskEmail(email: string): string {
  const atIndex = email.indexOf("@");
  const localPart = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  if (localPart.length === 1) {
    return `*@${domain}`;
  }

  return `${localPart[0]}${"*".repeat(Math.max(1, localPart.length - 2))}${localPart.at(-1)}@${domain}`;
}

export function buildAccountResponse(user: ClerkUserProjection, now: Date): AccountResponseV1 {
  const registeredPlan = accountPlanSchema.safeParse(user.privateMetadata.plan);
  const response = {
    schemaVersion: 1,
    account: {
      id: user.id,
      displayName: displayNameFor(user),
      maskedEmail: maskEmail(user.primaryEmail),
      plan: registeredPlan.success ? registeredPlan.data : "free",
      capabilities: ["cloudAccountV1"],
      updatedAt: now.toISOString(),
    },
  };

  return accountResponseV1Schema.parse(response);
}
