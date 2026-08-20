import { describe, expect, it } from "vitest";

import type { CloudRequest } from "../../../shared/contracts.js";

import {
  createSettingsPageModel,
  requestDestructiveConfirmation,
  settingsPageDefinition
} from "./settings.js";

function success(operation: "privacy/clear-searches" | "privacy/clear-favorites") {
  return {
    result: { ok: true as const, operation, data: { cleared: true as const } }
  };
}

function cloud(implementation: (request: CloudRequest) => Promise<{ result: unknown }>) {
  return {
    callFunction: async (options: { name: "api"; data: CloudRequest }) => implementation(options.data)
  };
}

describe("createSettingsPageModel", () => {
  it("shows fixture mode and the documented retention periods", () => {
    const model = createSettingsPageModel({ cloud: cloud(async () => success("privacy/clear-favorites")), setData: () => undefined });

    expect(model.getSnapshot()).toMatchObject({
      dataMode: "fixture",
      modeLabel: "测试数据",
      searchRetention: "搜索记录：30 天自动删除",
      securityLogRetention: "安全日志：30 天自动删除",
      favoritesRetention: "收藏：直到你主动删除或清空"
    });
  });

  it("rejects clearing favorites without confirmation before calling the cloud", async () => {
    let calls = 0;
    const model = createSettingsPageModel({
      cloud: cloud(async () => {
        calls += 1;
        return success("privacy/clear-favorites");
      }),
      setData: () => undefined
    });

    await expect(model.clearFavorites({ confirmed: false })).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    expect(calls).toBe(0);
  });

  it("clears favorites and searches only after confirmed requests", async () => {
    const requests: CloudRequest[] = [];
    const model = createSettingsPageModel({
      cloud: cloud(async (request) => {
        requests.push(request);
        return success(request.operation as "privacy/clear-searches" | "privacy/clear-favorites");
      }),
      setData: () => undefined
    });

    await model.clearFavorites({ confirmed: true });
    await model.clearSearches({ confirmed: true });

    expect(requests).toEqual([
      { operation: "privacy/clear-favorites", payload: {} },
      { operation: "privacy/clear-searches", payload: {} }
    ]);
    expect(model.getSnapshot().notice).toBe("搜索记录已清空");
  });

  it("uses native confirmation and never calls the cloud after cancellation", async () => {
    let calls = 0;
    const model = createSettingsPageModel({
      cloud: cloud(async () => {
        calls += 1;
        return success("privacy/clear-favorites");
      }),
      setData: () => undefined
    });

    const confirmed = await requestDestructiveConfirmation(
      { showModal: async () => ({ confirm: false, cancel: true }) },
      "清空全部收藏"
    );
    if (confirmed) {
      await model.clearFavorites({ confirmed });
    }

    expect(confirmed).toBe(false);
    expect(calls).toBe(0);
  });

  it("keeps a fixed safe error when a privacy request fails", async () => {
    const model = createSettingsPageModel({
      cloud: cloud(async () => Promise.reject(new Error("leak these internals"))),
      setData: () => undefined
    });

    await expect(model.clearSearches({ confirmed: true })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(model.getSnapshot()).toMatchObject({ errorCode: "SERVICE_UNAVAILABLE", notice: "" });
  });

  it("does not render a late privacy completion after dispose", async () => {
    let resolve!: (value: { result: unknown }) => void;
    const pending = new Promise<{ result: unknown }>((next) => { resolve = next; });
    const updates: unknown[] = [];
    const model = createSettingsPageModel({
      cloud: cloud(async () => pending),
      setData: (update) => updates.push(update)
    });

    const clear = model.clearFavorites({ confirmed: true });
    const updateCount = updates.length;
    model.dispose();
    resolve(success("privacy/clear-favorites"));
    await clear;

    expect(updates).toHaveLength(updateCount);
  });

  it("contains a native-confirmed page action failure instead of exposing an internal error", async () => {
    const originalWx = (globalThis as { wx?: unknown }).wx;
    (globalThis as { wx?: unknown }).wx = {
      showModal: async () => ({ confirm: true, cancel: false })
    };
    const page = {
      __model: {
        clearFavorites: async () => Promise.reject(new Error("raw cloud failure"))
      }
    };

    await expect(settingsPageDefinition.onClearFavoritesTap.call(page)).resolves.toBeUndefined();

    (globalThis as { wx?: unknown }).wx = originalWx;
  });
});
