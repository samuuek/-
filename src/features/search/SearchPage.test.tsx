import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VideoRecord } from "../../domain/video";
import type { SearchProgressEvent } from "../../types/radar-api";
import { SearchPage } from "./SearchPage";

const completeVideo: VideoRecord = {
  platform: "douyin",
  platformVideoId: "work-001",
  canonicalUrl: "https://www.douyin.com/video/work-001",
  authorPlatformId: "author-001",
  authorName: "小周职场说",
  authorUrl: "https://www.douyin.com/user/author-001",
  title: "拒绝无效加班的三句话",
  body: "把工作汇报说清楚",
  contentType: "口播",
  hashtags: ["职场成长", "工作汇报"],
  publishedAt: "2026-08-12T08:00:00.000Z",
  followers: 42_000,
  likes: 18_000,
  comments: 860,
  collections: 1_200,
  shares: 540,
  capturedAt: "2026-08-16T08:00:00.000Z",
};

function installRadarApi(records: VideoRecord[]) {
  let progressListener: ((event: SearchProgressEvent) => void) | undefined;
  const search = {
    start: vi.fn().mockResolvedValue({ jobId: "00000000-0000-4000-8000-000000000000" }),
    cancel: vi.fn().mockResolvedValue({ cancelled: true }),
    listResults: vi.fn().mockResolvedValue({ items: records, total: records.length }),
    onProgress: vi.fn((listener: (event: SearchProgressEvent) => void) => {
      progressListener = listener;
      return () => undefined;
    }),
  };
  Object.defineProperty(window, "radar", {
    configurable: true,
    value: { search },
  });
  return {
    ...search,
    emitProgress: (event: SearchProgressEvent) => progressListener?.(event),
  };
}

describe("SearchPage", () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "radar");
  });

  it("shows approved defaults and a complete result card", async () => {
    installRadarApi([completeVideo]);

    render(<SearchPage />);

    expect(screen.getByLabelText("最大粉丝数")).toHaveValue(50_000);
    expect(screen.getByLabelText("最小点赞数")).toHaveValue(10_000);
    expect(screen.getByLabelText("最小赞粉比")).toHaveValue(30);
    expect(await screen.findByText("拒绝无效加班的三句话")).toBeVisible();
    expect(screen.getByText("1.8万")).toBeVisible();
    expect(screen.getByRole("link", { name: "打开原视频" })).toHaveAttribute(
      "href",
      expect.stringMatching(/^https:/),
    );
    expect(screen.getByRole("button", { name: "拆解视频" })).toBeEnabled();
  });

  it("requires a topic before starting a search", async () => {
    installRadarApi([]);
    const user = userEvent.setup();

    render(<SearchPage />);

    const startButton = screen.getByRole("button", { name: "开始搜索" });
    expect(startButton).toBeDisabled();
    await user.type(screen.getByLabelText("主题或 #话题"), "#工作汇报");
    expect(startButton).toBeEnabled();
  });

  it("normalizes topics and sends every editable filter", async () => {
    const search = installRadarApi([]);
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长 #工作汇报");
    await user.clear(screen.getByLabelText("最大粉丝数"));
    await user.type(screen.getByLabelText("最大粉丝数"), "30000");
    await user.clear(screen.getByLabelText("最小点赞数"));
    await user.type(screen.getByLabelText("最小点赞数"), "20000");
    await user.clear(screen.getByLabelText("最小赞粉比"));
    await user.type(screen.getByLabelText("最小赞粉比"), "50");
    await user.selectOptions(screen.getByLabelText("发布时间"), "30");
    await user.clear(screen.getByLabelText("单平台上限"));
    await user.type(screen.getByLabelText("单平台上限"), "20");
    await user.click(screen.getByLabelText("小红书"));
    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    await waitFor(() => expect(search.start).toHaveBeenCalledWith({
      query: "职场成长",
      hashtags: ["工作汇报"],
      filters: {
        platforms: ["douyin"],
        maxFollowers: 30_000,
        minLikes: 20_000,
        minLikeFollowerRatio: 0.5,
        publishedWithinDays: 30,
        perPlatformLimit: 20,
      },
    }));
    await user.click(screen.getByRole("button", { name: "取消搜索" }));
    expect(search.cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000000");
    act(() => {
      search.emitProgress({
        jobId: "00000000-0000-4000-8000-000000000000",
        progress: { platform: "douyin", phase: "searching", scanned: 3, matched: 2 },
        done: true,
        cancelled: true,
      });
    });
    expect(await screen.findByText("搜索已取消，已保留当前结果")).toBeVisible();
  });

  it("uses ten-card pages and marks missing metrics explicitly", async () => {
    const records = Array.from({ length: 11 }, (_, index) => ({
      ...completeVideo,
      platformVideoId: `work-${index}`,
      canonicalUrl: `https://www.douyin.com/video/work-${index}`,
      title: `结果 ${index + 1}`,
      followers: index === 0 ? null : completeVideo.followers,
      likes: index === 0 ? null : completeVideo.likes,
      comments: index === 0 ? null : completeVideo.comments,
    }));
    installRadarApi(records);
    const user = userEvent.setup();
    render(<SearchPage />);

    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(10));
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getAllByText("暂无数据").length).toBeGreaterThanOrEqual(4);
    await user.selectOptions(screen.getByLabelText("每页数量"), "20");
    expect(screen.getAllByRole("article")).toHaveLength(11);
  });

  it("navigates the selected video record and stable key to analysis", async () => {
    installRadarApi([completeVideo]);
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.click(await screen.findByRole("button", { name: "拆解视频" }));

    expect(screen.getByRole("heading", { name: "视频拆解准备" })).toBeVisible();
    expect(screen.getByText("视频标识 douyin:work-001")).toBeVisible();
    expect(screen.getByText("拒绝无效加班的三句话")).toBeVisible();
    expect(screen.getByRole("link", { name: "查看待拆解原视频" })).toHaveAttribute("href", completeVideo.canonicalUrl);
  });

  it("enters running state before the start IPC promise resolves", async () => {
    const search = installRadarApi([]);
    search.start.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");

    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    expect(screen.getByRole("button", { name: "搜索中…" })).toBeDisabled();
    expect(screen.getByText("正在检查平台登录状态…")).toBeVisible();
  });

  it("ignores progress events from a different search job", async () => {
    const search = installRadarApi([]);
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");
    await user.click(screen.getByRole("button", { name: "开始搜索" }));
    await screen.findByText("正在检查平台登录状态…");
    await waitFor(() => expect(search.listResults).toHaveBeenCalledWith({
      jobId: "00000000-0000-4000-8000-000000000000",
      limit: 1_000,
      offset: 0,
    }));

    act(() => {
      search.emitProgress({
        jobId: "10000000-0000-4000-8000-000000000000",
        progress: { platform: "xiaohongshu", phase: "searching", scanned: 99, matched: 88 },
        done: false,
        cancelled: false,
      });
    });

    expect(screen.queryByText(/已读取 99 条/)).not.toBeInTheDocument();
    expect(screen.getByText("正在检查平台登录状态…")).toBeVisible();
  });

  it("replays matching progress that arrives before start returns the job id", async () => {
    const search = installRadarApi([]);
    search.start.mockImplementation(async () => {
      search.emitProgress({
        jobId: "00000000-0000-4000-8000-000000000000",
        progress: { platform: "douyin", phase: "complete", scanned: 12, matched: 10 },
        done: true,
        cancelled: false,
      });
      return { jobId: "00000000-0000-4000-8000-000000000000" };
    });
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");

    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    expect(await screen.findByText("抖音：已读取 12 条，找到 10 条")).toBeVisible();
    expect(screen.getByRole("button", { name: "开始搜索" })).toBeEnabled();
  });
});
