import {
  cloudResponseSchema,
  parseCloudRequest,
  type CloudRequest,
  type CloudResponse
} from "../../shared/contracts.js";
import { cloudErrorCodeSchema } from "../../shared/domain.js";

type ErrorCloudResponse = Extract<CloudResponse, { ok: false }>;

export type ClientErrorCode = ErrorCloudResponse["error"]["code"];

const SAFE_CLIENT_MESSAGES: Record<ClientErrorCode, string> = {
  ACCESS_DENIED: "Access has not been approved.",
  INVALID_REQUEST: "The request was invalid.",
  NOT_FOUND: "The requested data was not found.",
  RATE_LIMITED: "Too many requests were made. Please try again later.",
  SERVICE_UNAVAILABLE: "The service is temporarily unavailable."
};

export class CloudClientError extends Error {
  readonly code: ClientErrorCode;

  constructor(code: ClientErrorCode) {
    super(SAFE_CLIENT_MESSAGES[code]);
    this.code = code;
    this.name = "CloudClientError";
  }
}

export type CloudFunctionAdapter = {
  callFunction(options: { name: "api"; data: CloudRequest }): Promise<{ result: unknown }>;
};

export async function callCloud<TData>(
  cloud: CloudFunctionAdapter,
  request: CloudRequest
): Promise<TData> {
  const parsedRequest = safeParseRequest(request);
  if (!parsedRequest) {
    throw new CloudClientError("INVALID_REQUEST");
  }

  let rawResult: unknown;
  try {
    const response = await cloud.callFunction({
      name: "api",
      data: parsedRequest
    });
    rawResult = response.result;
  } catch {
    throw new CloudClientError("SERVICE_UNAVAILABLE");
  }

  const parsedResponse = cloudResponseSchema.safeParse(rawResult);
  if (!parsedResponse.success) {
    throw new CloudClientError("SERVICE_UNAVAILABLE");
  }

  const response = parsedResponse.data;
  if (!response.ok) {
    throw new CloudClientError(response.error.code);
  }

  if (response.operation !== parsedRequest.operation) {
    throw new CloudClientError("SERVICE_UNAVAILABLE");
  }

  return response.data as TData;
}

export function toClientError(error: unknown) {
  if (error instanceof CloudClientError) {
    return error;
  }

  if (typeof error === "object" && error !== null && "code" in error) {
    const parsedCode = cloudErrorCodeSchema.safeParse((error as { code?: unknown }).code);
    if (parsedCode.success) {
      return new CloudClientError(parsedCode.data);
    }
  }

  return new CloudClientError("SERVICE_UNAVAILABLE");
}

function safeParseRequest(request: CloudRequest) {
  try {
    return parseCloudRequest(request);
  } catch {
    return null;
  }
}
