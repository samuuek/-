import { z } from "zod";
import type { StructuredLogger } from "../logging/redacting-logger";

export type ModelStatus = "not-installed" | "stopped" | "ready" | "error";

export interface ModelRuntimeStatus {
  state: ModelStatus;
  selectedModel: string;
}

export interface LocalModelInfo {
  name: string;
  estimatedSizeBytes: number;
  modifiedAt: string | null;
}

export interface ModelGenerationRequest {
  taskId: string;
  model: string;
  prompt: string;
  format?: Readonly<Record<string, unknown>>;
}

export interface ModelGenerationResult {
  model: string;
  response: string;
}

export class UnsafeModelEndpointError extends Error {
  override readonly name = "UnsafeModelEndpointError";
}

export class ModelResponseError extends Error {
  override readonly name = "ModelResponseError";
}

interface ModelRuntimeOptions {
  endpoint: string;
  selectedModel?: string;
  storageDirectory?: string;
  fetch?: typeof globalThis.fetch;
  isInstalled?: () => Promise<boolean>;
  connectTimeoutMs?: number;
  generationTimeoutMs?: number;
  logger?: Pick<StructuredLogger, "info" | "error">;
}

const modelsResponseSchema = z.object({
  models: z.array(z.object({
    name: z.string().min(1),
    size: z.number().nonnegative(),
    modified_at: z.string().min(1),
  }).passthrough()),
}).strict();

const generationResponseSchema = z.object({
  model: z.string().min(1).optional(),
  response: z.string(),
}).passthrough();

function validateEndpoint(value: string): { url: URL; display: string } {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new UnsafeModelEndpointError("Local model endpoint is invalid");
  }
  const hostname = endpoint.hostname.toLowerCase();
  const originalAuthority = value.match(/^http:\/\/([^/?#]+)/i)?.[1] ?? "";
  const authorityMatch = originalAuthority.match(/^(localhost|127\.0\.0\.1):([1-9]\d{0,4})$/i);
  const explicitPort = Number(authorityMatch?.[2] ?? 0);
  const hasExactLoopbackAuthority = authorityMatch !== null && explicitPort <= 65_535;
  if (
    endpoint.protocol !== "http:"
    || endpoint.username !== ""
    || endpoint.password !== ""
    || (hostname !== "127.0.0.1" && hostname !== "localhost")
    || !hasExactLoopbackAuthority
    || endpoint.pathname !== "/"
    || endpoint.search !== ""
    || endpoint.hash !== ""
  ) {
    throw new UnsafeModelEndpointError("Local model endpoint must be an explicit IPv4 loopback host and port");
  }
  return { url: endpoint, display: `http://${originalAuthority}` };
}

function timeoutReason(): DOMException {
  return new DOMException("Local model request timed out", "TimeoutError");
}

function cancelledReason(): DOMException {
  return new DOMException("Local model generation cancelled", "AbortError");
}

const silentLogger: Pick<StructuredLogger, "info" | "error"> = {
  info: () => undefined,
  error: () => undefined,
};

export class ModelRuntime {
  readonly #endpoint: URL;
  readonly #endpointDisplay: string;
  readonly #selectedModel: string;
  readonly #storageDirectory: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #isInstalled: () => Promise<boolean>;
  readonly #connectTimeoutMs: number;
  readonly #generationTimeoutMs: number;
  readonly #logger: Pick<StructuredLogger, "info" | "error">;
  readonly #active = new Map<string, AbortController>();

  constructor(options: ModelRuntimeOptions) {
    const endpoint = validateEndpoint(options.endpoint);
    this.#endpoint = endpoint.url;
    this.#endpointDisplay = endpoint.display;
    this.#selectedModel = options.selectedModel ?? "qwen2.5:3b";
    this.#storageDirectory = options.storageDirectory ?? "";
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#isInstalled = options.isInstalled ?? (async () => false);
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 2_000;
    this.#generationTimeoutMs = options.generationTimeoutMs ?? 120_000;
    this.#logger = options.logger ?? silentLogger;
  }

  configuration() {
    return {
      endpoint: this.#endpointDisplay,
      selectedModel: this.#selectedModel,
      storageDirectory: this.#storageDirectory,
    };
  }

  async status(): Promise<ModelRuntimeStatus> {
    try {
      const models = await this.#requestModels(this.#connectTimeoutMs);
      return {
        state: models.some((model) => model.name === this.#selectedModel) ? "ready" : "error",
        selectedModel: this.#selectedModel,
      };
    } catch (error) {
      if (error instanceof ModelResponseError) {
        return { state: "error", selectedModel: this.#selectedModel };
      }
      const installed = await this.#isInstalled().catch(() => false);
      return { state: installed ? "stopped" : "not-installed", selectedModel: this.#selectedModel };
    }
  }

  listModels(): Promise<LocalModelInfo[]> {
    return this.#requestModels(this.#connectTimeoutMs);
  }

  async generate(request: ModelGenerationRequest, signal?: AbortSignal): Promise<ModelGenerationResult> {
    if (this.#active.has(request.taskId)) throw new Error("Model task is already active");
    const controller = new AbortController();
    this.#active.set(request.taskId, controller);
    const forwardAbort = () => controller.abort(cancelledReason());
    signal?.addEventListener("abort", forwardAbort, { once: true });
    if (signal?.aborted) forwardAbort();
    const timer = setTimeout(() => controller.abort(timeoutReason()), this.#generationTimeoutMs);
    this.#logger.info("local-model-generation-started");
    try {
      const response = await this.#fetch(new URL("/api/generate", this.#endpoint), {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          stream: false,
          ...(request.format === undefined ? {} : { format: request.format }),
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new ModelResponseError(`Local model returned HTTP ${response.status}`);
      const parsed = generationResponseSchema.safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) throw new ModelResponseError("Local model returned invalid JSON");
      this.#logger.info("local-model-generation-completed");
      return { model: parsed.data.model ?? request.model, response: parsed.data.response };
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (error instanceof ModelResponseError) throw error;
      this.#logger.error("local-model-generation-failed");
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forwardAbort);
      if (this.#active.get(request.taskId) === controller) this.#active.delete(request.taskId);
    }
  }

  cancel(taskId: string): boolean {
    const controller = this.#active.get(taskId);
    if (controller === undefined) return false;
    controller.abort(cancelledReason());
    return true;
  }

  async #requestModels(timeoutMs: number): Promise<LocalModelInfo[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(timeoutReason()), timeoutMs);
    try {
      const response = await this.#fetch(new URL("/api/tags", this.#endpoint), { redirect: "error", signal: controller.signal });
      if (!response.ok) throw new ModelResponseError(`Local model returned HTTP ${response.status}`);
      const parsed = modelsResponseSchema.safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) throw new ModelResponseError("Local model returned invalid model metadata");
      return parsed.data.models.map((model) => ({
        name: model.name,
        estimatedSizeBytes: model.size,
        modifiedAt: model.modified_at,
      }));
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
