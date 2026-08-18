import { auth } from "@clerk/nextjs/server";
import { createClerkBackendAdapter } from "../../../../src/clerk-backend";
import { createLogoutHandler } from "../../../../src/logout-handler";

export async function POST(request: Request): Promise<Response> {
  return createLogoutHandler({
    authenticate: async () => {
      const identity = await auth({ acceptsToken: "oauth_token" });

      return {
        isAuthenticated: identity.isAuthenticated,
        tokenType: identity.tokenType === "oauth_token" ? "oauth_token" : null,
        userId: identity.tokenType === "oauth_token" ? identity.subject : null,
        scopes: identity.tokenType === "oauth_token" ? identity.scopes ?? [] : [],
      };
    },
    revokeToken: async (token) => {
      const oauthApplicationId = process.env.CLERK_OAUTH_APPLICATION_ID;
      if (!oauthApplicationId) {
        throw new Error("CLERK_OAUTH_APPLICATION_ID is not configured");
      }

      await clerkBackend().revokeToken({ oauthApplicationId, token });
    },
  })(request);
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
