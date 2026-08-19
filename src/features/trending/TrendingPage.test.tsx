import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TrendingRequest } from "../../domain/trending";
import type { TrendingSnapshot } from "../../services/trending-service";
import type { TrendingStartResult } from "../../types/radar-api";
import { localDateBoundaryIso, TrendingPage } from "./TrendingPage";

const defaultRequest = { scope: "all" as const, window: "7d" as const, startAt: null, endAt: null, limit: 5 as const };

function snapshot(count = 10): TrendingSnapshot {
  const videos = Array.from({ length: count }, (_, index) => ({
    platform: index % 2 === 0 ? "douyin" as const : "xiaohongshu" as const,
    platformVideoId: `video-${index + 1}`,
    canonicalUrl: index % 2 === 0
      ? `https://www.douyin.com/video/video-${index + 1}`
      : `https://www.xiaohongshu.com/explore/video-${index + 1}`,
    authorPlatformId: `author-${index + 1}`,
    authorName: `作者 ${index + 1}`,
    authorUrl: `https://www.douyin.com/user/author-${index + 1}`,
    title: `热门视频 ${index + 1}`,
    body: null,
    contentType: "视频",
    hashtags: [`话题${index + 1}`],
    publishedAt: "2026-08-16T06:00:00.000Z",
    followers: index === 1 ? null : 1_000 + index,
    likes: 20_000 + index,
    comments: 300 + index,
    collections: null,
    shares: null,
    capturedAt: "2026-08-16T12:00:00.000Z",
    videoKey: `${index % 2 === 0 ? "douyin" : "xiaohongshu"}:video-${index + 1}`,
    rank: index + 1,
    likeFollowerRatio: index === 1 ? null : 2,
    freshness: 0.9,
    normalizedMetrics: { likes: 0.9, comments: 0.8, likeFollowerRatio: index === 1 ? null : 0.7, freshness: 0.9 },
    heatScore: 0.95 - index * 0.01,
    completeness: { available: index === 1 ? 3 : 4, expected: 4, ratio: index === 1 ? 0.75 : 1 },
  }));
  return {
    id: "00000000-0000-4000-8000-000000000001",
    request: { scope: "all", window: "7d", startAt: null, endAt: null, limit: count === 5 ? 5 : 10 },
    status: "completed",
    pausedPlatform: null,
    connectorVersions: { douyin: "mock-v1", xiaohongshu: "mock-v1" },
    algorithmVersion: "trending-ranking-v1",
    candidateInputs: [],
    videos,
    topics: videos.map((video, index) => ({
      rank: index + 1,
      name: `话题${index + 1}`,
      platforms: index === 0 ? ["douyin", "xiaohongshu"] : [video.platform],
      relatedVideoCount: index + 2,
      totalVisibleInteractions: 30_000 + index,
      trend: index === 1 ? null : 0.2,
      heatScore: 0.98 - index * 0.01,
      completeness: video.completeness,
    })),
    capturedAt: "2026-08-16T12:00:00.000Z",
  };
}

function installTrendingApi() {
  let listener: ((event: unknown) => void) | null = null;
  const trending = {
    discover: vi.fn(async (request: TrendingRequest): Promise<TrendingStartResult> => ({
      status: "started",
      jobId: "00000000-0000-4000-8000-000000000002",
      request: { ...request },
    } as TrendingStartResult)),
    cancel: vi.fn(async () => ({ cancelled: true })),
    latest: vi.fn(async (request: TrendingRequest): Promise<TrendingSnapshot | null> => snapshot(request.limit)),
    onProgress: vi.fn((next: (event: unknown) => void) => { listener = next; return () => { listener = null; }; }),
  };
  Object.defineProperty(window, "radar", { configurable: true, value: { trending } });
  return { trending, emit: (event: unknown) => listener?.(event) };
}

describe("TrendingPage", () => {
  afterEach(cleanup);

  it("converts custom local-day boundaries to ISO without assuming UTC", () => {
    const chinaOffset = () => -480;
    expect(localDateBoundaryIso("2026-08-10", false, chinaOffset)).toBe("2026-08-09T16:00:00.000Z");
    expect(localDateBoundaryIso("2026-08-10", true, chinaOffset)).toBe("2026-08-10T15:59:59.999Z");
  });

  it("loads the latest all-platform seven-day Top-5 snapshot into separate card sections", async () => {
    const { trending } = installTrendingApi();
    render(<TrendingPage onSearchTopic={() => undefined} />);

    expect(screen.getByLabelText("热门范围")).toHaveValue("all");
    expect(screen.getByLabelText("时间范围")).toHaveValue("7d");
    expect(screen.getByLabelText("显示数量")).toHaveValue("5");
    expect(await screen.findAllByRole("article", { name: /热门话题第/ })).toHaveLength(5);
    expect(screen.getAllByRole("article", { name: /热门视频第/ })).toHaveLength(5);
    expect(trending.latest).toHaveBeenCalledWith({ scope: "all", window: "7d", startAt: null, endAt: null, limit: 5 });
    expect(screen.getByText("抖音 + 小红书")).toBeVisible();
    expect(screen.getAllByText("完整度 100%").length).toBeGreaterThan(0);
  });

  it("switches to Top 10 and discovers with the selected request", async () => {
    const { trending } = installTrendingApi();
    const user = userEvent.setup();
    render(<TrendingPage onSearchTopic={() => undefined} />);
    await screen.findAllByRole("article", { name: /热门话题第/ });

    await user.selectOptions(screen.getByLabelText("显示数量"), "10");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));

    expect(trending.discover).toHaveBeenCalledWith({ scope: "all", window: "7d", startAt: null, endAt: null, limit: 10 });
  });

  it("does not lose an early terminal progress event before discover returns its job id", async () => {
    const { trending, emit } = installTrendingApi();
    trending.latest.mockResolvedValue(null);
    trending.discover.mockImplementation(async () => {
      emit({
        jobId: "00000000-0000-4000-8000-000000000002",
        request: defaultRequest,
        progress: { platform: null, phase: "completed", collected: 5 },
        snapshot: snapshot(5),
      });
      return { status: "started" as const, jobId: "00000000-0000-4000-8000-000000000002", request: defaultRequest } as TrendingStartResult;
    });
    const user = userEvent.setup();
    render(<TrendingPage onSearchTopic={() => undefined} />);
    await waitFor(() => expect(trending.latest).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "刷新热门" }));

    expect(await screen.findAllByRole("article", { name: /热门视频第/ })).toHaveLength(5);
    expect(screen.getByRole("button", { name: "刷新热门" })).toBeVisible();
  });

  it("adopts a busy main-process job so it can receive progress and cancel it", async () => {
    const { trending } = installTrendingApi();
    trending.latest.mockResolvedValue(null);
    trending.discover.mockResolvedValue({
      status: "busy",
      activeJobId: "00000000-0000-4000-8000-000000000099",
      request: defaultRequest,
    } as TrendingStartResult);
    const user = userEvent.setup();
    render(<TrendingPage onSearchTopic={() => undefined} />);
    await waitFor(() => expect(trending.latest).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    await user.click(screen.getByRole("button", { name: "取消刷新" }));

    expect(trending.cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000099");
  });

  it("does not adopt a busy job for different filters and adopts it after switching to the exact request", async () => {
    const { trending } = installTrendingApi();
    trending.latest.mockResolvedValue(null);
    trending.discover.mockResolvedValue({
      status: "busy",
      activeJobId: "00000000-0000-4000-8000-000000000098",
      request: { scope: "douyin", window: "7d", startAt: null, endAt: null, limit: 5 },
    } as TrendingStartResult);
    const user = userEvent.setup();
    render(<TrendingPage onSearchTopic={() => undefined} />);
    await waitFor(() => expect(trending.latest).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    expect(screen.getByRole("button", { name: "刷新热门" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("其他条件");
    expect(trending.cancel).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText("热门范围"), "douyin");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    await user.click(screen.getByRole("button", { name: "取消刷新" }));
    expect(trending.cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000098");
  });

  it("freezes the current-topic search job while an active discovery finishes", async () => {
    const { trending } = installTrendingApi();
    trending.latest.mockResolvedValue(null);
    const user = userEvent.setup();
    const view = render(<TrendingPage currentSearchJobId="search-A" onSearchTopic={() => undefined} />);
    await waitFor(() => expect(trending.latest).toHaveBeenCalled());
    await user.selectOptions(screen.getByLabelText("热门范围"), "current-topic");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));

    view.rerender(<TrendingPage currentSearchJobId="search-B" onSearchTopic={() => undefined} />);

    expect(trending.latest.mock.calls.some(([candidate]) => candidate.searchJobId === "search-B")).toBe(false);
  });

  it("refreshes the current-topic context after the active discovery reaches a terminal state", async () => {
    const { trending, emit } = installTrendingApi();
    trending.latest.mockResolvedValue(null);
    const user = userEvent.setup();
    const view = render(<TrendingPage currentSearchJobId="search-A" onSearchTopic={() => undefined} />);
    await waitFor(() => expect(trending.latest).toHaveBeenCalled());
    await user.selectOptions(screen.getByLabelText("热门范围"), "current-topic");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    const requestA = {
      scope: "current-topic" as const,
      window: "7d" as const,
      startAt: null,
      endAt: null,
      limit: 5 as const,
      searchJobId: "search-A",
    };
    emit({
      jobId: "00000000-0000-4000-8000-000000000002",
      request: requestA,
      progress: { platform: null, phase: "completed", collected: 0 },
      snapshot: { ...snapshot(5), request: requestA },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新热门" })).toBeVisible());

    view.rerender(<TrendingPage currentSearchJobId="search-B" onSearchTopic={() => undefined} />);
    await user.click(screen.getByRole("button", { name: "刷新热门" }));

    expect(trending.discover).toHaveBeenLastCalledWith({ ...requestA, searchJobId: "search-B" });
  });

  it("validates both custom dates and their order before discovery", async () => {
    const { trending } = installTrendingApi();
    const user = userEvent.setup();
    render(<TrendingPage onSearchTopic={() => undefined} />);
    await screen.findAllByRole("article", { name: /热门话题第/ });

    await user.selectOptions(screen.getByLabelText("时间范围"), "custom");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请选择完整的开始和结束日期");
    expect(trending.discover).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("开始日期"), "2026-08-10");
    await user.type(screen.getByLabelText("结束日期"), "2026-08-01");
    await user.click(screen.getByRole("button", { name: "刷新热门" }));
    expect(screen.getByRole("alert")).toHaveTextContent("结束日期不能早于开始日期");
  });

  it("prefills hashtag search, opens the safe original link, and hands a video to analysis", async () => {
    installTrendingApi();
    const onSearchTopic = vi.fn();
    const user = userEvent.setup();
    render(<TrendingPage onSearchTopic={onSearchTopic} />);
    await screen.findAllByRole("article", { name: /热门话题第/ });

    await user.click(screen.getAllByRole("button", { name: "搜索该话题" })[0]);
    expect(onSearchTopic).toHaveBeenCalledWith("#话题1");

    const original = screen.getAllByRole("link", { name: "打开原视频" })[0];
    expect(original).toHaveAttribute("href", "https://www.douyin.com/video/video-1");
    expect(original).toHaveAttribute("target", "_blank");

    await user.click(screen.getAllByRole("button", { name: "拆解视频" })[0]);
    expect(screen.getByRole("region", { name: "视频拆解" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "热门视频 1" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "返回热门发现" }));
    expect(await screen.findByRole("heading", { name: "近期热门灵感" })).toBeVisible();
  });

  it("fails closed when the trending preload bridge is unavailable", async () => {
    Object.defineProperty(window, "radar", { configurable: true, value: { search: {} } });
    render(<TrendingPage onSearchTopic={() => undefined} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("热门发现暂不可用");
    expect(screen.getByRole("button", { name: "刷新热门" })).toBeDisabled();
  });
});
