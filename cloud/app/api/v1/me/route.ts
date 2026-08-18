import { auth, clerkClient } from "@clerk/nextjs/server";
import type { ClerkUserProjection } from "../../../../src/account-contract";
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
      const user = await (await clerkClient()).users.getUser(userId);

      if (!user.primaryEmailAddress?.emailAddress) {
        throw new Error("Clerk user has no primary email");
      }

      return {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        username: user.username,
        primaryEmail: user.primaryEmailAddress.emailAddress,
        privateMetadata: user.privateMetadata,
      };
    },
    now: () => new Date(),
  })();
}
