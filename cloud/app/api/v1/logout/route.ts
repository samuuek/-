import { auth, clerkClient } from "@clerk/nextjs/server";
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

      await (await clerkClient()).oauthApplications.revokeToken({ oauthApplicationId, token });
    },
  })(request);
}
