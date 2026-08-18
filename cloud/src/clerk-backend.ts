const requestDeadlineMs = 10_000;
const maxResponseBytes = 64 * 1024;

export interface ClerkBackendUser {
  id: string;
  first_name: string | null;
  last_name: string | null;
  username: string | null;
  primary_email_address_id: string | null;
  email_addresses: Array<{ id: string; email_address: string }>;
  private_metadata: Record<string, unknown>;
}

export function createClerkBackendAdapter(deps: {
  fetch: typeof globalThis.fetch;
  secretKey: string;
  apiUrl?: string;
}) {
  const apiUrl = deps.apiUrl ?? "https://api.clerk.com";

  return {
    getUser: async (userId: string): Promise<ClerkBackendUser> => requestJson<ClerkBackendUser>(deps, apiUrl, {
      method: "GET",
      path: `/users/${encodeURIComponent(userId)}`,
    }),
    revokeToken: async ({ oauthApplicationId, token }: { oauthApplicationId: string; token: string }): Promise<void> => {
      await requestNoContent(deps, apiUrl, {
        method: "POST",
        path: `/oauth_applications/${encodeURIComponent(oauthApplicationId)}/revoke_token`,
        body: JSON.stringify({ token }),
      });
    },
  };
}

async function requestJson<T>(
  deps: { fetch: typeof globalThis.fetch; secretKey: string },
  apiUrl: string,
  request: { method: "GET" | "POST"; path: string; body?: string },
): Promise<T> {
  const response = await fetchClerk(deps, apiUrl, request);
  const body = await readBoundedBody(response);

  if (!response.ok) {
    throw new Error("Clerk request failed");
  }

  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error("Clerk response was invalid");
  }
}

async function requestNoContent(
  deps: { fetch: typeof globalThis.fetch; secretKey: string },
  apiUrl: string,
  request: { method: "GET" | "POST"; path: string; body?: string },
): Promise<void> {
  const response = await fetchClerk(deps, apiUrl, request);
  if (response.status === 204) {
    return;
  }

  await readBoundedBody(response);
  if (!response.ok) {
    throw new Error("Clerk request failed");
  }
}

async function fetchClerk(
  deps: { fetch: typeof globalThis.fetch; secretKey: string },
  apiUrl: string,
  request: { method: "GET" | "POST"; path: string; body?: string },
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestDeadlineMs);

  try {
    const response = await deps.fetch(new URL(`/v1${request.path}`, apiUrl).toString(), {
      method: request.method,
      headers: {
        Authorization: `Bearer ${deps.secretKey}`,
        "Content-Type": "application/json",
      },
      body: request.body,
      signal: controller.signal,
    });

    return await withDeadline(response, controller.signal);
  } catch (error) {
    if (error instanceof Error && error.message === "Clerk response exceeds 64 KiB") {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new Error("Clerk request timed out");
    }
    throw new Error("Clerk request failed");
  } finally {
    clearTimeout(timeout);
  }
}

async function withDeadline(response: Response, signal: AbortSignal): Promise<Response> {
  if (!response.body || response.status === 204) {
    return response;
  }

  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
    void response.body.cancel().catch(() => undefined);
    throw new Error("Clerk response exceeds 64 KiB");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  try {
    while (true) {
      const next = await readWithAbort(reader, signal);
      if (next.done) {
        break;
      }

      bytesRead += next.value.byteLength;
      if (bytesRead > maxResponseBytes) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Clerk response exceeds 64 KiB");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function readBoundedBody(response: Response): Promise<string> {
  if (response.status === 204) {
    return "";
  }

  return response.text();
}

function readWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      void reader.cancel().catch(() => undefined);
      reject(new Error("Clerk request timed out"));
    };

    if (signal.aborted) {
      abort();
      return;
    }

    signal.addEventListener("abort", abort, { once: true });
    void reader.read().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
