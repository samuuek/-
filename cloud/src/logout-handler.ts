import { z } from "zod";
import type { OAuthIdentity } from "./me-handler";

const maxRequestBytes = 8 * 1024;
const logoutRequestSchema = z.object({
  refreshToken: z.string().min(1),
}).strict();

export function createLogoutHandler(deps: {
  authenticate(): Promise<OAuthIdentity>;
  revokeToken(token: string): Promise<void>;
}): (request: Request) => Promise<Response> {
  return async (request) => {
    let identity: OAuthIdentity;

    try {
      identity = await deps.authenticate();
    } catch {
      return jsonResponse(401, { error: "unauthorized" });
    }

    if (!identity.isAuthenticated || identity.tokenType !== "oauth_token") {
      return jsonResponse(401, { error: "unauthorized" });
    }

    let refreshToken: string;
    try {
      refreshToken = parseRequest(await readLimitedBody(request));
    } catch {
      return jsonResponse(400, { error: "invalid-request" });
    }

    try {
      await deps.revokeToken(refreshToken);
      return new Response(null, { status: 204, headers: securityHeaders() });
    } catch {
      return jsonResponse(503, { error: "logout-unavailable" });
    }
  };
}

async function readLimitedBody(request: Request): Promise<string> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && Number(declaredLength) > maxRequestBytes) {
    throw new Error("Request body is too large");
  }

  if (!request.body) {
    throw new Error("Request body is required");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    bytesRead += value.byteLength;
    if (bytesRead > maxRequestBytes) {
      await reader.cancel();
      throw new Error("Request body is too large");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(bytes);
}

function parseRequest(body: string): string {
  return logoutRequestSchema.parse(JSON.parse(body)).refreshToken;
}

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: securityHeaders() });
}

function securityHeaders(): HeadersInit {
  return {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
}
