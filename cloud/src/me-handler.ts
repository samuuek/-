import { buildAccountResponse, type ClerkUserProjection } from "./account-contract";

export interface OAuthIdentity {
  isAuthenticated: boolean;
  tokenType: "oauth_token" | null;
  userId: string | null;
  scopes: string[];
}

export function createMeHandler(deps: {
  authenticate(): Promise<OAuthIdentity>;
  getUser(userId: string): Promise<ClerkUserProjection>;
  now(): Date;
}): () => Promise<Response> {
  return async () => {
    let identity: OAuthIdentity;

    try {
      identity = await deps.authenticate();
    } catch {
      return jsonResponse(401, { error: "unauthorized" });
    }

    if (!isAuthorized(identity)) {
      return jsonResponse(401, { error: "unauthorized" });
    }

    try {
      const user = await deps.getUser(identity.userId);
      return jsonResponse(200, buildAccountResponse(user, deps.now()));
    } catch {
      return jsonResponse(503, { error: "account-unavailable" });
    }
  };
}

function isAuthorized(identity: OAuthIdentity): identity is OAuthIdentity & { userId: string } {
  return identity.isAuthenticated
    && identity.tokenType === "oauth_token"
    && typeof identity.userId === "string"
    && identity.scopes.includes("profile")
    && identity.scopes.includes("email");
}

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
