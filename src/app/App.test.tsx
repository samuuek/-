import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

const defaultTrendingRequest = { scope: "all" as const, window: "7d" as const, startAt: null, endAt: null, limit: 5 as const };

describe("App", () => {
  afterEach(cleanup);
  it("shows the product name and search navigation", () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        trending: {
          discover: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000001", request: defaultTrendingRequest }),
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

  it("shows platform accounts and local model status together on settings", async () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        search: {
          start: vi.fn(),
          resume: vi.fn(),
          openRecoveryWindow: vi.fn(),
          cancel: vi.fn(),
          getLatestRecovery: vi.fn(async () => null),
          listResults: vi.fn(async () => ({ items: [], total: 0 })),
          onProgress: vi.fn(() => () => undefined),
        },
        accounts: {
          getStatus: vi.fn(async () => "logged-out"),
          openLogin: vi.fn(),
          clearSession: vi.fn(),
        },
        analysis: {
          health: vi.fn(async () => ({
            status: { state: "ready", selectedModel: "qwen2.5:3b" },
            configuration: { endpoint: "http://127.0.0.1:11434", selectedModel: "qwen2.5:3b", storageDirectory: "models" },
          })),
          models: vi.fn(async () => []),
          generate: vi.fn(),
          cancel: vi.fn(),
        },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("link", { name: "平台与模型设置" }));

    expect(screen.getByRole("heading", { name: "平台账号" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "本地模型" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "软件账号" })).toBeVisible();
    expect(screen.getByText("软件账号服务暂时不可用")).toBeVisible();
    expect(await screen.findByRole("button", { name: "抖音 扫码登录" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "小红书 扫码登录" })).toBeEnabled();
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
        trending: { discover: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000001", request: defaultTrendingRequest }), cancel: async () => ({ cancelled: true }), latest: async () => snapshot, onProgress: () => () => undefined },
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

  it("keeps an active trending job controllable while navigating away and back", async () => {
    let progressListener: ((event: any) => void) | null = null;
    const cancel = vi.fn(async () => ({ cancelled: true }));
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        trending: {
          discover: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000009", request: defaultTrendingRequest }),
          cancel,
          latest: async () => null,
          onProgress: (listener: (event: any) => void) => { progressListener = listener; return () => { progressListener = null; }; },
        },
        search: { start: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000002" }), cancel: async () => ({ cancelled: true }), listResults: async () => ({ items: [], total: 0 }), onProgress: () => () => undefined },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("link", { name: "热门发现" }));
    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    expect(screen.getByRole("button", { name: "取消刷新" })).toBeVisible();
    await user.click(screen.getByRole("link", { name: "主题搜索" }));
    await user.click(screen.getByRole("link", { name: "热门发现" }));

    await user.click(screen.getByRole("button", { name: "取消刷新" }));
    expect(cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000009");
    expect(progressListener).not.toBeNull();
    act(() => progressListener?.({
      jobId: "00000000-0000-4000-8000-000000000009",
      request: defaultTrendingRequest,
      progress: { platform: null, phase: "cancelled", collected: 0 },
      snapshot: {
        id: "00000000-0000-4000-8000-000000000010",
        request: { scope: "all", window: "7d", startAt: null, endAt: null, limit: 5 },
        status: "cancelled",
        pausedPlatform: null,
        connectorVersions: {},
        algorithmVersion: "trending-ranking-v1",
        candidateInputs: [], videos: [], topics: [],
        capturedAt: "2026-08-16T12:00:00.000Z",
      },
    }));
    expect(screen.getByRole("status")).toHaveTextContent("刷新已取消，已保留当前结果");
  });

  it("keeps a current-topic trending job bound to the search that started it", async () => {
    let trendingProgress: ((event: any) => void) | null = null;
    const searchStart = vi.fn()
      .mockResolvedValueOnce({ status: "started", jobId: "00000000-0000-4000-8000-0000000000a1" })
      .mockResolvedValueOnce({ status: "started", jobId: "00000000-0000-4000-8000-0000000000b2" });
    const discover = vi.fn(async (request) => ({
      status: "started" as const,
      jobId: "00000000-0000-4000-8000-0000000000c3",
      request,
    }));
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        accounts: {
          getStatus: async () => "authenticated",
          openLogin: async () => "authenticated",
          clearSession: async () => undefined,
        },
        trending: {
          discover,
          cancel: async () => ({ cancelled: true }),
          latest: async () => null,
          onProgress: (listener: (event: any) => void) => { trendingProgress = listener; return () => { trendingProgress = null; }; },
        },
        search: {
          start: searchStart,
          cancel: async () => ({ cancelled: true }),
          listResults: async () => ({ items: [], total: 0 }),
          onProgress: () => () => undefined,
        },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByLabelText("主题或 #话题"), "主题 A");
    await waitFor(() => expect(screen.getByRole("button", { name: "开始搜索" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "开始搜索" }));
    await user.click(screen.getByRole("link", { name: "热门发现" }));
    await user.selectOptions(screen.getByLabelText("热门范围"), "current-topic");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));

    expect(discover).toHaveBeenCalledWith({
      scope: "current-topic",
      window: "7d",
      startAt: null,
      endAt: null,
      limit: 5,
      searchJobId: "00000000-0000-4000-8000-0000000000a1",
    });

    await user.click(screen.getByRole("link", { name: "主题搜索" }));
    await user.type(screen.getByLabelText("主题或 #话题"), "主题 B");
    await waitFor(() => expect(screen.getByRole("button", { name: "开始搜索" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "开始搜索" }));
    await user.click(screen.getByRole("link", { name: "热门发现" }));

    expect(screen.getByRole("button", { name: "取消刷新" })).toBeVisible();
    const frozenRequest = {
      scope: "current-topic" as const,
      window: "7d" as const,
      startAt: null,
      endAt: null,
      limit: 5 as const,
      searchJobId: "00000000-0000-4000-8000-0000000000a1",
    };
    act(() => trendingProgress?.({
      jobId: "00000000-0000-4000-8000-0000000000c3",
      request: frozenRequest,
      progress: { platform: null, phase: "completed", collected: 0 },
      snapshot: {
        id: "00000000-0000-4000-8000-0000000000d4",
        request: frozenRequest,
        status: "completed",
        pausedPlatform: null,
        connectorVersions: {},
        algorithmVersion: "trending-ranking-v1",
        candidateInputs: [], videos: [], topics: [],
        capturedAt: "2026-08-16T12:00:00.000Z",
      },
    }));
    expect(screen.getByRole("status")).toHaveTextContent("热门结果已更新");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    expect(discover).toHaveBeenLastCalledWith({ ...frozenRequest, searchJobId: "00000000-0000-4000-8000-0000000000b2" });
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
