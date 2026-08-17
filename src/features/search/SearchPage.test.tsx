import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchResultRecord } from "../../domain/video";
import type { SearchProgressEvent } from "../../types/radar-api";
import { SearchPage } from "./SearchPage";

const completeVideo: SearchResultRecord = {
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
  matchType: "direct-topic",
  matchedTerms: ["职场成长", "#工作汇报"],
};

function installRadarApi(records: SearchResultRecord[]) {
  let progressListener: ((event: SearchProgressEvent) => void) | undefined;
  const search = {
    start: vi.fn().mockResolvedValue({ status: "started", jobId: "00000000-0000-4000-8000-000000000000" }),
    cancel: vi.fn().mockResolvedValue({ cancelled: true }),
    listResults: vi.fn().mockResolvedValue({ items: records, total: records.length }),
    resume: vi.fn().mockResolvedValue({
      status: "resumed",
      jobId: "00000000-0000-4000-8000-000000000000",
    }),
    getLatestRecovery: vi.fn().mockResolvedValue(null),
    openRecoveryWindow: vi.fn().mockResolvedValue({ status: "focused" }),
    onProgress: vi.fn((listener: (event: SearchProgressEvent) => void) => {
      progressListener = listener;
      return () => undefined;
    }),
  };
  Object.defineProperty(window, "radar", {
    configurable: true,
    value: {
      accounts: {
        getStatus: vi.fn(async () => "authenticated" as const),
        openLogin: vi.fn(async () => "verification-required" as const),
        clearSession: vi.fn(async () => undefined),
      },
      search,
    },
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
        outcome: { status: "cancelled", reason: { code: "cancelled-by-user" } },
      });
    });
    expect(await screen.findByText("搜索已取消，已保留当前结果")).toBeVisible();
  });

  it("reports the started job for current-topic trending discovery", async () => {
    installRadarApi([]);
    const onSearchJobStarted = vi.fn();
    const user = userEvent.setup();
    render(<SearchPage onSearchJobStarted={onSearchJobStarted} />);

    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");
    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    expect(onSearchJobStarted).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000000");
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
        outcome: null,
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
        outcome: { status: "completed", reason: null },
      });
      return { status: "started", jobId: "00000000-0000-4000-8000-000000000000" };
    });
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");

    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    expect(await screen.findByText("搜索完成：已读取 12 条，找到 10 条")).toBeVisible();
    expect(screen.getByRole("button", { name: "开始搜索" })).toBeEnabled();
  });

  it("renders the explicit match type and only the exact matched terms", async () => {
    installRadarApi([{
      ...completeVideo,
      hashtags: ["职场成长", "工作汇报", "平台推荐"],
      matchType: "hashtag",
      matchedTerms: ["#工作汇报"],
    }]);

    render(<SearchPage />);

    expect(await screen.findByText("话题标签命中")).toBeVisible();
    expect(screen.getByText("#工作汇报")).toBeVisible();
    expect(screen.queryByText("#平台推荐")).not.toBeInTheDocument();
    expect(screen.queryByText("#职场成长")).not.toBeInTheDocument();
  });

  it.each([
    {
      outcome: { status: "paused" as const, reason: { code: "login-expired" as const, platform: "douyin" as const } },
      phase: "paused" as const,
      copy: "抖音登录已失效，搜索已暂停；请重新登录后重试",
    },
    {
      outcome: { status: "failed" as const, reason: { code: "platform-error" as const, platform: "xiaohongshu" as const } },
      phase: "failed" as const,
      copy: "小红书搜索失败，请检查网络或平台状态后重试",
    },
  ])("renders actionable $phase terminal copy", async ({ outcome, phase, copy }) => {
    const search = installRadarApi([]);
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");
    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    act(() => {
      search.emitProgress({
        jobId: "00000000-0000-4000-8000-000000000000",
        progress: { platform: outcome.reason.platform, phase, scanned: 4, matched: 1, reason: outcome.reason },
        outcome,
      });
    });

    expect(await screen.findByText(copy)).toBeVisible();
    expect(screen.getByRole("button", { name: "开始搜索" })).toBeEnabled();
  });

  it("clears the prior job selection when a new search starts", async () => {
    installRadarApi([completeVideo]);
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.click(await screen.findByRole("checkbox", { name: /选择视频/ }));
    expect(screen.getByText("已选择 1 条")).toBeVisible();
    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");

    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    expect(screen.getByText("已选择 0 条")).toBeVisible();
  });

  it("renders a typed busy start result without treating it as a running job", async () => {
    const search = installRadarApi([completeVideo]);
    search.getLatestRecovery.mockResolvedValue({
      jobId: "00000000-0000-4000-8000-000000000000",
      platform: "douyin",
      reason: "verification-required",
      scanned: 1,
      matched: 1,
      preservedCount: 1,
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-verification-required",
      resumable: true,
    });
    search.start.mockResolvedValue({
      status: "busy",
      activeJobId: "10000000-0000-4000-8000-000000000000",
    });
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.click(await screen.findByRole("checkbox", { name: /选择视频/ }));
    await user.type(screen.getByLabelText("主题或 #话题"), "职场成长");

    await user.click(screen.getByRole("button", { name: "开始搜索" }));

    expect(await screen.findByText("已有搜索正在运行，请等待完成或取消后重试")).toBeVisible();
    expect(screen.getByRole("button", { name: "开始搜索" })).toBeEnabled();
    expect(screen.getByRole("article")).toBeVisible();
    expect(screen.getByText("已选择 1 条")).toBeVisible();
    expect(screen.getByRole("heading", { name: "抖音搜索需要手动验证" })).toBeVisible();
  });

  it("loads the latest paused job after restart and continues the same job", async () => {
    const search = installRadarApi([completeVideo]);
    search.getLatestRecovery.mockResolvedValue({
      jobId: "00000000-0000-4000-8000-000000000000",
      platform: "douyin",
      reason: "verification-required",
      scanned: 7,
      matched: 4,
      preservedCount: 4,
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-verification-required",
      resumable: true,
    });
    const user = userEvent.setup();
    render(<SearchPage />);
    const continueButton = await screen.findByRole("button", { name: "继续" });

    await user.click(screen.getByRole("button", { name: "打开验证窗口" }));
    expect(search.openRecoveryWindow).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000000");

    await user.click(continueButton);

    expect(search.resume).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000000");
    act(() => {
      search.emitProgress({
        jobId: "10000000-0000-4000-8000-000000000000",
        progress: { platform: "xiaohongshu", phase: "complete", scanned: 99, matched: 88 },
        outcome: { status: "completed", reason: null },
      });
    });
    expect(screen.queryByText(/已读取 99 条/)).not.toBeInTheDocument();
    act(() => {
      search.emitProgress({
        jobId: "00000000-0000-4000-8000-000000000000",
        progress: { platform: "xiaohongshu", phase: "complete", scanned: 9, matched: 6 },
        outcome: { status: "completed", reason: null },
      });
    });
    expect(await screen.findByText("搜索完成：已读取 9 条，找到 6 条")).toBeVisible();
    expect(screen.queryByRole("button", { name: "继续" })).not.toBeInTheDocument();
  });

  it("enters running state before resume returns and keeps recovery after resume failure", async () => {
    const search = installRadarApi([completeVideo]);
    search.getLatestRecovery.mockResolvedValue({
      jobId: "00000000-0000-4000-8000-000000000000",
      platform: "xiaohongshu",
      reason: "login-expired",
      scanned: 3,
      matched: 2,
      preservedCount: 2,
      pageUrl: null,
      diagnostic: "xiaohongshu-login-expired",
      resumable: true,
    });
    let rejectResume!: (error: Error) => void;
    search.resume.mockImplementation(() => new Promise((_, reject) => { rejectResume = reject; }));
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.click(await screen.findByRole("checkbox", { name: /选择视频/ }));

    await user.click(await screen.findByRole("button", { name: "继续" }));

    expect(screen.getByRole("button", { name: "继续中…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "搜索中…" })).toBeDisabled();
    rejectResume(new Error("account still expired"));
    expect(await screen.findByText("继续搜索失败，请确认登录或验证已完成后重试")).toBeVisible();
    expect(screen.getByRole("button", { name: "继续" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "小红书登录已失效" })).toBeVisible();
  });

  it.each([
    {
      result: { status: "busy" as const, activeJobId: "10000000-0000-4000-8000-000000000000" },
      copy: "已有搜索正在运行，请等待完成或取消后重试",
    },
    {
      result: { status: "not-resumable" as const },
      copy: "继续搜索失败，请确认登录或验证已完成后重试",
    },
  ])("keeps the recovery card for a $result.status resume response", async ({ result, copy }) => {
    const search = installRadarApi([completeVideo]);
    search.getLatestRecovery.mockResolvedValue({
      jobId: "00000000-0000-4000-8000-000000000000",
      platform: "douyin",
      reason: "verification-required",
      scanned: 2,
      matched: 2,
      preservedCount: 2,
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-verification-required",
      resumable: true,
    });
    search.resume.mockResolvedValue(result);
    const user = userEvent.setup();
    render(<SearchPage />);

    await user.click(await screen.findByRole("checkbox", { name: /选择视频/ }));

    await user.click(await screen.findByRole("button", { name: "继续" }));

    expect(await screen.findByText(copy)).toBeVisible();
    expect(screen.getByRole("button", { name: "继续" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "抖音搜索需要手动验证" })).toBeVisible();
    expect(screen.getByRole("article")).toBeVisible();
    expect(screen.getByText("已选择 1 条")).toBeVisible();
  });

  it("keeps the recovery card when resume pauses again for login", async () => {
    const search = installRadarApi([]);
    search.getLatestRecovery.mockResolvedValue({
      jobId: "00000000-0000-4000-8000-000000000000",
      platform: "douyin",
      reason: "verification-required",
      scanned: 1,
      matched: 1,
      preservedCount: 1,
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-verification-required",
      resumable: true,
    });
    const user = userEvent.setup();
    render(<SearchPage />);
    await user.click(await screen.findByRole("button", { name: "继续" }));

    act(() => {
      search.emitProgress({
        jobId: "00000000-0000-4000-8000-000000000000",
        progress: {
          platform: "douyin",
          phase: "paused",
          scanned: 1,
          matched: 1,
          reason: {
            code: "login-expired",
            platform: "douyin",
            diagnostic: "douyin-login-expired",
            pageUrl: null,
          },
        },
        outcome: {
          status: "paused",
          reason: {
            code: "login-expired",
            platform: "douyin",
            diagnostic: "douyin-login-expired",
            pageUrl: null,
          },
        },
      });
    });

    expect(await screen.findByRole("heading", { name: "抖音登录已失效" })).toBeVisible();
    expect(screen.getByRole("button", { name: "继续" })).toBeEnabled();
  });
});
