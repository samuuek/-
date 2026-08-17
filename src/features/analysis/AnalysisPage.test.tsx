import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VideoRecord } from "../../domain/video";
import type { AnalysisProgressEvent } from "../../types/radar-api";
import { AnalysisPage } from "./AnalysisPage";

const video: VideoRecord = {
  platform: "douyin", platformVideoId: "work-001", canonicalUrl: "https://www.douyin.com/video/work-001",
  authorPlatformId: "author-1", authorName: "小周职场说", authorUrl: "https://www.douyin.com/user/author-1",
  title: "拒绝无效加班的三句话", body: "公开简介", contentType: "口播", hashtags: ["职场"],
  publishedAt: "2026-08-12T08:00:00.000Z", followers: 42000, likes: 18000, comments: 860,
  collections: 1200, shares: 540, capturedAt: "2026-08-16T08:00:00.000Z",
};
const record = {
  id: "00000000-0000-4000-8000-000000000002", videoKey: "douyin:work-001", schemaVersion: 1 as const,
  completeness: "full" as const, sourceMode: "caption" as const, modelIdentifier: "qwen2.5:3b",
  createdAt: "2026-08-17T00:00:00.000Z", updatedAt: "2026-08-17T00:00:00.000Z",
  analysis: {
    completeness: "full" as const, sourceText: { mode: "caption" as const, text: "原字幕证据" }, summary: "三句话拒绝无效加班",
    audience: ["职场新人"], contentType: "口播", hook: "你不是不努力", structure: [{ section: "开头", purpose: "提出冲突", evidence: "原字幕证据" }],
    emotions: ["共鸣"], painPoints: ["无效加班"], benefits: ["表达模板"], callToAction: "收藏", script: "原字幕证据",
    viralFactors: ["强痛点"], reusableFormula: "冲突 + 三步表达", warnings: [],
  },
};

function install(options: { history?: typeof record[]; status?: unknown } = {}) {
  let listener: ((event: AnalysisProgressEvent) => void) | undefined;
  const analysis = {
    health: vi.fn(), models: vi.fn(), start: vi.fn(async () => ({ status: "started" as const, taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001" })),
    cancel: vi.fn(async () => ({ cancelled: true })), retry: vi.fn(async () => ({ status: "started" as const, taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001" })),
    status: vi.fn(async () => options.status ?? ({ status: "idle" as const })), history: vi.fn(async () => options.history ?? []),
    onProgress: vi.fn((next: (event: AnalysisProgressEvent) => void) => { listener = next; return () => undefined; }),
  };
  Object.defineProperty(window, "radar", { configurable: true, value: { search: {}, analysis } });
  return { analysis, emit: (event: AnalysisProgressEvent) => listener?.(event) };
}

describe("AnalysisPage", () => {
  afterEach(() => { cleanup(); Reflect.deleteProperty(window, "radar"); vi.restoreAllMocks(); });

  it("shows the selected source and safe original link before starting, then starts only this video", async () => {
    const { analysis } = install();
    const user = userEvent.setup();
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    expect(screen.getByRole("heading", { name: video.title })).toBeVisible();
    expect(screen.getByText("小周职场说")).toBeVisible();
    expect(screen.getByRole("link", { name: "打开原视频" })).toHaveAttribute("href", video.canonicalUrl);
    expect(await screen.findByText("准备开始本地拆解")).toBeVisible();
    expect(analysis.start).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: "仅本次临时处理声音" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "开始拆解" }));
    expect(analysis.start).toHaveBeenCalledWith({ videoKey: "douyin:work-001", allowLocalAudio: false });
  });

  it("renders recognized source separately from independent AI cards and copies only one section", async () => {
    const { analysis } = install({ history: [record] });
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    expect((await screen.findAllByText("原字幕证据"))[0]).toBeVisible();
    expect(screen.getByRole("heading", { name: "识别文本" })).toBeVisible();
    for (const name of ["内容摘要", "开头钩子", "内容结构", "内容来源", "爆款因素", "可复用公式"]) {
      expect(screen.getByRole("heading", { name })).toBeVisible();
    }
    await user.click(screen.getByRole("button", { name: "复制内容摘要" }));
    expect(writeText).toHaveBeenCalledWith("三句话拒绝无效加班");
    expect(analysis.start).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "重新拆解" }));
    expect(analysis.retry).toHaveBeenCalledWith(record.id);
  });

  it("makes cancellation and retry explicit and discloses metadata-only limitations", async () => {
    const { analysis, emit } = install();
    const user = userEvent.setup();
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    await user.click(await screen.findByRole("button", { name: "开始拆解" }));
    act(() => emit({ taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001", phase: "transcribing" }));
    expect(screen.getByText("正在识别视频内容…")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "取消拆解" }));
    expect(analysis.cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    act(() => emit({ taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001", phase: "cancelled" }));
    await user.click(screen.getByRole("button", { name: "重新拆解" }));
    expect(analysis.start).toHaveBeenCalledTimes(2);
  });

  it("passes an explicit one-time audio opt-in only after the user checks it", async () => {
    const { analysis } = install(); const user = userEvent.setup();
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    await user.click(screen.getByRole("checkbox", { name: "仅本次临时处理声音" }));
    await user.click(screen.getByRole("button", { name: "开始拆解" }));
    expect(analysis.start).toHaveBeenCalledWith({ videoKey: "douyin:work-001", allowLocalAudio: true });
  });

  it("reattaches a matching running task before loading history and does not let old history mark it complete", async () => {
    const { analysis } = install({ history: [record], status: { status: "running", taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001", phase: "analyzing" } });
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    expect(await screen.findByText("本地模型正在分析…")).toBeVisible();
    expect(screen.getByRole("button", { name: "取消拆解" })).toBeVisible();
    expect(analysis.start).not.toHaveBeenCalled();
  });

  it("does not take over a running task for another video", async () => {
    const { analysis } = install({ status: { status: "running", taskId: "00000000-0000-4000-8000-000000000009", videoKey: "xiaohongshu:other", phase: "transcribing" } });
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    expect(await screen.findByText("另一条视频正在拆解，请稍后再试")).toBeVisible();
    expect(screen.queryByRole("button", { name: "取消拆解" })).not.toBeInTheDocument();
    expect(analysis.start).not.toHaveBeenCalled();
  });

  it("applies a matching terminal event that arrives while status reconciliation is pending", async () => {
    type PendingStatus = { status: "running"; taskId: string; videoKey: string; phase: "analyzing" };
    let resolveStatus!: (value: PendingStatus) => void;
    const { analysis, emit } = install();
    analysis.status.mockImplementationOnce(() => new Promise<PendingStatus>((resolve) => { resolveStatus = resolve; }));
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    await waitFor(() => expect(analysis.status).toHaveBeenCalledTimes(1));
    act(() => emit({ taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001", phase: "complete", analysisId: record.id, analysis: record }));
    await act(async () => resolveStatus({ status: "running", taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001", phase: "analyzing" }));
    expect(await screen.findByText("拆解已完成")).toBeVisible();
    expect(screen.getByText("三句话拒绝无效加班")).toBeVisible();
  });
});
