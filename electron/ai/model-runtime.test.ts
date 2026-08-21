import { describe, expect, it, vi } from "vitest";

import {
  ModelResponseError,
  ModelRuntime,
  UnsafeModelEndpointError,
} from "./model-runtime";

const endpoint = "http://127.0.0.1:11434";

function jsonResponse(value: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

describe("ModelRuntime", () => {
  it("accepts an explicit canonical loopback host and port without dropping the port", () => {
    const runtime = new ModelRuntime({ endpoint: "http://localhost:80" });
    expect(runtime.configuration().endpoint).toBe("http://localhost:80");
  });

  it.each([
    "https://127.0.0.1:11434",
    "http://example.com:11434",
    "http://user@localhost:11434",
    "http://localhost",
    "http://localhost:0",
    "http://localhost:011434",
    "http://[::1]:11434",
    "http://127.0.0.1:11434.evil.test",
    "http://2130706433:11434",
  ])("rejects the ambiguous or non-loopback endpoint %s", (unsafeEndpoint) => {
    expect(() => new ModelRuntime({ endpoint: unsafeEndpoint })).toThrow(UnsafeModelEndpointError);
  });

  it("reports an unavailable, uninstalled service without starting or downloading anything", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const runtime = new ModelRuntime({ endpoint, fetch, isInstalled: async () => false });

    await expect(runtime.status()).resolves.toEqual({ state: "not-installed", selectedModel: "qwen2.5:3b" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports stopped when an installed service cannot be reached", async () => {
    const runtime = new ModelRuntime({
      endpoint,
      fetch: vi.fn().mockRejectedValue(new TypeError("fetch failed")),
      isInstalled: async () => true,
    });
    await expect(runtime.status()).resolves.toEqual({ state: "stopped", selectedModel: "qwen2.5:3b" });
  });

  it("lists runtime model sizes and reports ready when the selected model exists", async () => {
    const fetch = vi.fn().mockImplementation(async () => jsonResponse({ models: [
      { name: "qwen2.5:3b", size: 2_100_000_000, modified_at: "2026-08-16T00:00:00Z" },
    ] }));
    const runtime = new ModelRuntime({ endpoint, fetch, storageDirectory: "D:\\LocalModels" });

    await expect(runtime.listModels()).resolves.toEqual([
      { name: "qwen2.5:3b", estimatedSizeBytes: 2_100_000_000, modifiedAt: "2026-08-16T00:00:00Z" },
    ]);
    await expect(runtime.status()).resolves.toEqual({ state: "ready", selectedModel: "qwen2.5:3b" });
    expect(runtime.configuration()).toEqual({
      endpoint,
      selectedModel: "qwen2.5:3b",
      storageDirectory: "D:\\LocalModels",
    });
  });

  it("accepts the real Ollama tag shape but exposes only allowlisted model metadata", async () => {
    const fetch = vi.fn().mockImplementation(async () => jsonResponse({ models: [{
      name: "qwen2.5:3b",
      model: "qwen2.5:3b",
      modified_at: "2026-08-16T00:00:00.000Z",
      size: 2_100_000_000,
      digest: "sha256:public-digest",
      details: { format: "gguf", family: "qwen2", parameter_size: "3B", quantization_level: "Q4_K_M" },
      malicious: { secret: "must-not-cross-the-bridge" },
    }] }));
    const runtime = new ModelRuntime({ endpoint, fetch });

    await expect(runtime.listModels()).resolves.toEqual([{
      name: "qwen2.5:3b",
      estimatedSizeBytes: 2_100_000_000,
      modifiedAt: "2026-08-16T00:00:00.000Z",
    }]);
    expect(JSON.stringify(await runtime.listModels())).not.toContain("malicious");
    expect(JSON.stringify(await runtime.listModels())).not.toContain("digest");
  });

  it("rejects Ollama tag entries missing required modification metadata", async () => {
    const runtime = new ModelRuntime({ endpoint, fetch: vi.fn().mockResolvedValue(jsonResponse({
      models: [{ name: "qwen2.5:3b", size: 2_100_000_000 }],
    })) });
    await expect(runtime.listModels()).rejects.toBeInstanceOf(ModelResponseError);
  });

  it("turns invalid response JSON into a typed error", async () => {
    const runtime = new ModelRuntime({
      endpoint,
      fetch: vi.fn().mockResolvedValue(new Response("not-json", { status: 200 })),
    });

    await expect(runtime.generate({
      taskId: "00000000-0000-4000-8000-000000000001",
      model: "qwen2.5:3b",
      prompt: "private prompt",
    })).rejects.toBeInstanceOf(ModelResponseError);
  });

  it("forwards a caller supplied JSON schema to the local generation endpoint", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ model: "qwen2.5:3b", response: "{}" }));
    const runtime = new ModelRuntime({ endpoint, fetch });
    const format = {
      type: "object",
      additionalProperties: false,
      required: ["summary"],
      properties: { summary: { type: "string", minLength: 1 } },
    };

    await runtime.generate({
      taskId: "00000000-0000-4000-8000-000000000008",
      model: "qwen2.5:3b",
      prompt: "private prompt",
      format,
    });

    const init = fetch.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toMatchObject({ format });
  });

  it("forbids redirects so loopback requests cannot escape to another origin", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ models: [] }));
    const runtime = new ModelRuntime({ endpoint, fetch });

    await runtime.listModels();

    expect(fetch).toHaveBeenCalledWith(new URL("http://127.0.0.1:11434/api/tags"), expect.objectContaining({ redirect: "error" }));
  });

  it("cancels a running generation and never logs prompt or response content", async () => {
    const log = vi.fn();
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const runtime = new ModelRuntime({ endpoint, fetch, logger: { info: log, error: log } });
    const pending = runtime.generate({
      taskId: "00000000-0000-4000-8000-000000000002",
      model: "qwen2.5:3b",
      prompt: "SECRET PROMPT",
    });

    expect(runtime.cancel("00000000-0000-4000-8000-000000000002")).toBe(true);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("SECRET PROMPT");
  });

  it("normalizes caller abort reasons to an AbortError", async () => {
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const runtime = new ModelRuntime({ endpoint, fetch });
    const controller = new AbortController();
    const pending = runtime.generate({
      taskId: "00000000-0000-4000-8000-000000000004",
      model: "qwen2.5:3b",
      prompt: "p",
    }, controller.signal);

    controller.abort("untyped caller reason");

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("applies absolute connect and generation timeouts", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const runtime = new ModelRuntime({ endpoint, fetch, connectTimeoutMs: 25, generationTimeoutMs: 50 });
    const status = runtime.status();
    await vi.advanceTimersByTimeAsync(25);
    await expect(status).resolves.toEqual({ state: "not-installed", selectedModel: "qwen2.5:3b" });
    const generation = runtime.generate({ taskId: "00000000-0000-4000-8000-000000000003", model: "qwen2.5:3b", prompt: "p" });
    const generationExpectation = expect(generation).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(50);
    await generationExpectation;
    vi.useRealTimers();
  });
});
