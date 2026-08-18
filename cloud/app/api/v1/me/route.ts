import { auth } from "@clerk/nextjs/server";
import type { ClerkUserProjection } from "../../../../src/account-contract";
import { createClerkBackendAdapter } from "../../../../src/clerk-backend";
import { createMeHandler } from "../../../../src/me-handler";

export async function GET(): Promise<Response> {
  return createMeHandler({
    authenticate: async () => {
      const identity = await auth({ acceptsToken: "oauth_token" });

      return {
        isAuthenticated: identity.isAuthenticated,
        tokenType: identity.tokenType === "oauth_token" ? "oauth_token" : null,
        userId: identity.tokenType === "oauth_token" ? identity.subject : null,
        scopes: identity.tokenType === "oauth_token" ? identity.scopes ?? [] : [],
      };
    },
    getUser: async (userId): Promise<ClerkUserProjection> => {
      const user = await clerkBackend().getUser(userId);
      const primaryEmail = user.email_addresses.find((email) => email.id === user.primary_email_address_id)?.email_address;

      if (!primaryEmail) {
        throw new Error("Clerk user has no primary email");
      }

      return {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        username: user.username,
        primaryEmail,
        privateMetadata: user.private_metadata,
      };
    },
    now: () => new Date(),
  })();
}

function clerkBackend() {
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    throw new Error("CLERK_SECRET_KEY is not configured");
  }

  return createClerkBackendAdapter({
    fetch: globalThis.fetch,
    secretKey,
    apiUrl: process.env.CLERK_API_URL,
  });
}
