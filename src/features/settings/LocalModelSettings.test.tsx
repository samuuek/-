import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocalModelSettings } from "./LocalModelSettings";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "radar");
});

describe("LocalModelSettings", () => {
  it("fails closed while keeping search-only mode available when the bridge is missing", async () => {
    Object.defineProperty(window, "radar", { configurable: true, value: {} });
    render(<LocalModelSettings />);
    expect(await screen.findByText("模型服务不可用")).toBeVisible();
    expect(screen.getByRole("button", { name: "检查环境" })).toBeDisabled();
    expect(screen.getByText("仅搜索与导出")).toBeVisible();
  });

  it("shows runtime status, selected model, supplied size, storage directory, and install guidance", async () => {
    const health = vi.fn(async () => ({
      status: { state: "ready" as const, selectedModel: "qwen2.5:3b" },
      configuration: { endpoint: "http://127.0.0.1:11434", selectedModel: "qwen2.5:3b", storageDirectory: "D:\\RadarModels" },
    }));
    const models = vi.fn(async () => [{ name: "qwen2.5:3b", estimatedSizeBytes: 2_147_483_648, modifiedAt: null }]);
    Object.defineProperty(window, "radar", { configurable: true, value: { analysis: { health, models, generate: vi.fn(), cancel: vi.fn() } } });
    render(<LocalModelSettings />);

    expect(await screen.findByText("运行正常")).toBeVisible();
    expect(screen.getByText("qwen2.5:3b")).toBeVisible();
    expect(screen.getByText("2.0 GB")).toBeVisible();
    expect(screen.getByText("D:\\RadarModels")).toBeVisible();
    expect(screen.getByRole("link", { name: "安装说明" })).toHaveAttribute("href", "#local-model-install-guide");

    await userEvent.click(screen.getByRole("button", { name: "检查环境" }));
    expect(health).toHaveBeenCalledTimes(2);
  });

  it("does not let an older failed check replace a newer successful status", async () => {
    const olderHealth = deferred<never>();
    const newerHealth = deferred<{ status: { state: "ready"; selectedModel: string }; configuration: { endpoint: string; selectedModel: string; storageDirectory: string } }>();
    const health = vi.fn().mockReturnValueOnce(olderHealth.promise).mockReturnValueOnce(newerHealth.promise);
    const models = vi.fn().mockResolvedValue([]);
    Object.defineProperty(window, "radar", { configurable: true, value: { analysis: { health, models, generate: vi.fn(), cancel: vi.fn() } } });
    const user = userEvent.setup();
    render(<LocalModelSettings />);

    await user.click(screen.getByRole("button", { name: "检查环境" }));
    newerHealth.resolve({
      status: { state: "ready", selectedModel: "qwen2.5:3b" },
      configuration: { endpoint: "http://127.0.0.1:11434", selectedModel: "qwen2.5:3b", storageDirectory: "models" },
    });
    expect(await screen.findByText("运行正常")).toBeVisible();

    await act(async () => {
      olderHealth.reject(new Error("older failure"));
      await Promise.resolve();
    });
    expect(screen.getByText("运行正常")).toBeVisible();
  });

  it.each([
    ["not-installed", "尚未安装"],
    ["stopped", "服务未运行"],
    ["error", "模型配置异常"],
  ] as const)("preserves the %s health state when model listing fails", async (state, label) => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: { analysis: {
        health: vi.fn(async () => ({
          status: { state, selectedModel: "qwen2.5:3b" },
          configuration: { endpoint: "http://127.0.0.1:11434", selectedModel: "qwen2.5:3b", storageDirectory: "models" },
        })),
        models: vi.fn(async () => { throw new Error("tags unavailable"); }),
        generate: vi.fn(),
        cancel: vi.fn(),
      } },
    });
    render(<LocalModelSettings />);

    expect(await screen.findByText(label)).toBeVisible();
    expect(screen.getByRole("button", { name: "检查环境" })).toBeEnabled();
    expect(screen.getByText("暂无数据")).toBeVisible();
  });

  it("keeps environment retry enabled when the health request fails but the bridge exists", async () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: { analysis: {
        health: vi.fn(async () => { throw new Error("health unavailable"); }),
        models: vi.fn(async () => []),
        generate: vi.fn(),
        cancel: vi.fn(),
      } },
    });
    render(<LocalModelSettings />);

    expect(await screen.findByText("模型服务不可用")).toBeVisible();
    expect(screen.getByRole("button", { name: "检查环境" })).toBeEnabled();
  });
});
