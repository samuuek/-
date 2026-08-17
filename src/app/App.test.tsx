import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
  afterEach(cleanup);
  it("shows the product name and search navigation", () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        trending: {
          discover: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000001" }),
          cancel: async () => ({ cancelled: true }),
          latest: async () => null,
          onProgress: () => () => undefined,
        },
        search: {
          start: async () => ({ jobId: "00000000-0000-4000-8000-000000000000" }),
          cancel: async () => ({ cancelled: true }),
          listResults: async () => ({ items: [], total: 0 }),
          onProgress: () => () => undefined,
        },
      },
    });

    render(<App />);

    expect(screen.getByRole("heading", { name: "视频灵感雷达" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "主导航" })).toBeVisible();
    expect(screen.getByRole("link", { name: "热门发现" })).toBeVisible();
    expect(screen.getByRole("link", { name: "主题搜索" })).toBeVisible();
    expect(screen.getByLabelText("主题或 #话题")).toBeVisible();
  });

  it("takes a trending topic into search with its hashtag prefilled", async () => {
    const snapshot = {
      id: "00000000-0000-4000-8000-000000000001",
      request: { scope: "all" as const, window: "7d" as const, startAt: null, endAt: null, limit: 5 as const },
      status: "completed" as const,
      pausedPlatform: null,
      connectorVersions: { douyin: "mock-v1" },
      algorithmVersion: "trending-ranking-v1" as const,
      candidateInputs: [],
      videos: [],
      topics: [{ rank: 1, name: "职场成长", platforms: ["douyin" as const], relatedVideoCount: 8, totalVisibleInteractions: 20_000, trend: 0.2, heatScore: 0.9, completeness: { available: 4, expected: 4, ratio: 1 } }],
      capturedAt: "2026-08-16T12:00:00.000Z",
    };
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        trending: { discover: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000001" }), cancel: async () => ({ cancelled: true }), latest: async () => snapshot, onProgress: () => () => undefined },
        search: { start: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000002" }), cancel: async () => ({ cancelled: true }), listResults: async () => ({ items: [], total: 0 }), onProgress: () => () => undefined },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("link", { name: "热门发现" }));
    await user.click(await screen.findByRole("button", { name: "搜索该话题" }));

    expect(screen.getByRole("link", { name: "主题搜索" })).toHaveClass("active");
    expect(screen.getByLabelText("主题或 #话题")).toHaveValue("#职场成长");
  });

  it("opens platform account settings from the main navigation", async () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        accounts: {
          getStatus: async () => "logged-out",
          openLogin: async () => "verification-required",
          clearSession: async () => undefined,
        },
        search: {
          start: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000000" }),
          cancel: async () => ({ cancelled: true }),
          listResults: async () => ({ items: [], total: 0 }),
          onProgress: () => () => undefined,
        },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("link", { name: "平台与模型设置" }));

    expect(screen.getByRole("heading", { name: "平台账号" })).toBeVisible();
    expect(screen.getByText("抖音 未登录")).toBeVisible();
    expect(screen.getByText("小红书 未登录")).toBeVisible();
  });
});
