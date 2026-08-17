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

function install(history = [] as typeof record[]) {
  let listener: ((event: AnalysisProgressEvent) => void) | undefined;
  const analysis = {
    health: vi.fn(), models: vi.fn(), start: vi.fn(async () => ({ status: "started" as const, taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001" })),
    cancel: vi.fn(async () => ({ cancelled: true })), retry: vi.fn(async () => ({ status: "started" as const, taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001" })),
    status: vi.fn(async () => ({ status: "idle" as const })), history: vi.fn(async () => history),
    onProgress: vi.fn((next: (event: AnalysisProgressEvent) => void) => { listener = next; return () => undefined; }),
  };
  Object.defineProperty(window, "radar", { configurable: true, value: { search: {}, analysis } });
  return { analysis, emit: (event: AnalysisProgressEvent) => listener?.(event) };
}

describe("AnalysisPage", () => {
  afterEach(() => { cleanup(); Reflect.deleteProperty(window, "radar"); vi.restoreAllMocks(); });

  it("shows the selected source and safe original link before starting, then starts only this video", async () => {
    const { analysis } = install();
    render(<AnalysisPage video={video} onBack={() => undefined} />);
    expect(screen.getByRole("heading", { name: video.title })).toBeVisible();
    expect(screen.getByText("小周职场说")).toBeVisible();
    expect(screen.getByRole("link", { name: "打开原视频" })).toHaveAttribute("href", video.canonicalUrl);
    await waitFor(() => expect(analysis.start).toHaveBeenCalledWith("douyin:work-001"));
  });

  it("renders recognized source separately from independent AI cards and copies only one section", async () => {
    const { analysis } = install([record]);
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
    await waitFor(() => expect(analysis.start).toHaveBeenCalled());
    act(() => emit({ taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001", phase: "transcribing" }));
    expect(screen.getByText("正在识别视频内容…")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "取消拆解" }));
    expect(analysis.cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    act(() => emit({ taskId: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:work-001", phase: "cancelled" }));
    await user.click(screen.getByRole("button", { name: "重新拆解" }));
    expect(analysis.start).toHaveBeenCalledTimes(2);
  });
});
