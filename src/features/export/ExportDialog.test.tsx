import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ExportHistoryEntry, ExportPreview, ExportResult } from "../../../electron/export/export-service";
import { ExportDialog } from "./ExportDialog";
import { ExportHistory } from "./ExportHistory";

const snapshotToken = "00000000-0000-4000-8000-000000000010";
const preview = {
  scope: "current-filter",
  counts: { results: 12, analyses: 3, trendingTopics: 5, trendingVideos: 5 },
  sheets: ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"],
  canSave: true,
  snapshotToken,
} satisfies ExportPreview;

function installExportApi(overrides: Partial<NonNullable<Window["radar"]["export"]>> = {}) {
  const api = {
    preview: vi.fn(async () => preview),
    save: vi.fn(async () => ({ status: "saved" as const, path: "C:\\Exports\\雷达.xlsx", recordCount: 12 })),
    listHistory: vi.fn(async () => [] as ExportHistoryEntry[]),
    ...overrides,
  };
  Object.defineProperty(window, "radar", { configurable: true, value: { export: api } });
  return api;
}

describe("ExportDialog", () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "radar");
  });

  it("previews the current filter with exact counts and five workbook sheets", async () => {
    const api = installExportApi();
    render(<ExportDialog open selectedVideoKeys={["douyin:work-1"]} onClose={() => undefined} />);

    expect(await screen.findByRole("dialog", { name: "导出 Excel" })).toBeVisible();
    await waitFor(() => expect(api.preview).toHaveBeenCalledWith({ scope: "current-filter", selectedVideoKeys: [] }));
    expect(screen.getByText("12 条搜索结果")).toBeVisible();
    expect(screen.getByText("3 条视频拆解")).toBeVisible();
    for (const sheet of preview.sheets) expect(screen.getByText(sheet)).toBeVisible();
    expect(screen.getByRole("button", { name: "保存 Excel" })).toBeEnabled();
  });

  it("explains and disables selected-only export when nothing is selected", async () => {
    const api = installExportApi({ preview: vi.fn(async (): Promise<ExportPreview> => ({ ...preview, scope: "selected-only", counts: { ...preview.counts, results: 0 }, canSave: false })) });
    const user = userEvent.setup();
    render(<ExportDialog open selectedVideoKeys={[]} onClose={() => undefined} />);

    await user.click(screen.getByRole("radio", { name: "仅导出已选择" }));

    expect(await screen.findByText("请先选择至少一条视频结果")).toBeVisible();
    expect(screen.getByRole("button", { name: "保存 Excel" })).toBeDisabled();
    expect(api.save).not.toHaveBeenCalled();
  });

  it("saves selected stable keys and reports success only after save resolves", async () => {
    let resolveSave!: (value: { status: "saved"; path: string; recordCount: number }) => void;
    const api = installExportApi({ save: vi.fn((): Promise<ExportResult> => new Promise((resolve) => { resolveSave = resolve; })) });
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<ExportDialog open selectedVideoKeys={["douyin:work-1"]} onClose={() => undefined} onSaved={onSaved} />);
    await screen.findByText("12 条搜索结果");
    await user.click(screen.getByRole("radio", { name: "仅导出已选择" }));
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ scope: "selected-only", selectedVideoKeys: ["douyin:work-1"] }));

    await user.click(screen.getByRole("button", { name: "保存 Excel" }));
    expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "当前筛选结果" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "仅导出已选择" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "关闭导出窗口" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(onSaved).not.toHaveBeenCalled();
    resolveSave({ status: "saved", path: "C:\\Exports\\雷达.xlsx", recordCount: 1 });

    expect(await screen.findByText("已保存 1 条结果")).toBeVisible();
    expect(screen.getByText("C:\\Exports\\雷达.xlsx")).toBeVisible();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(api.save).toHaveBeenCalledWith({
      scope: "selected-only",
      selectedVideoKeys: ["douyin:work-1"],
      snapshotToken,
    });
  });

  it("reports that the file was saved when history persistence is unavailable", async () => {
    const api = installExportApi({ save: vi.fn(async () => ({
      status: "saved-with-warning",
      path: "C:\\Exports\\雷达.xlsx",
      recordCount: 12,
      warning: "history-unavailable",
    } as never)) });
    const user = userEvent.setup();
    render(<ExportDialog open selectedVideoKeys={[]} onClose={() => undefined} />);
    await screen.findByText("12 条搜索结果");

    await user.click(screen.getByRole("button", { name: "保存 Excel" }));

    expect(await screen.findByText("文件已保存，但未能写入导出记录")).toBeVisible();
    expect(screen.getByText("C:\\Exports\\雷达.xlsx")).toBeVisible();
  });

  it("shows an actionable file-in-use error", async () => {
    const api = installExportApi({ save: vi.fn(async () => { throw new Error("file-in-use"); }) });
    const user = userEvent.setup();
    render(<ExportDialog open selectedVideoKeys={[]} onClose={() => undefined} />);
    await screen.findByText("12 条搜索结果");

    await user.click(screen.getByRole("button", { name: "保存 Excel" }));

    expect(await screen.findByText("文件正在被占用，请关闭 Excel 后重试")).toBeVisible();
    expect(api.save).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
  });
});

describe("ExportHistory", () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "radar");
  });

  it("shows only saved export metadata and aggregate counts", async () => {
    installExportApi({
      listHistory: vi.fn(async (): Promise<ExportHistoryEntry[]> => [{
        id: "00000000-0000-4000-8000-000000000001",
        path: "C:\\Exports\\雷达.xlsx",
        scope: "selected-only",
        counts: { results: 2, analyses: 1, trendingTopics: 5, trendingVideos: 5 },
        recordCount: 2,
        generatedAt: "2026-08-17T08:30:00.000Z",
      }]),
    });

    render(<ExportHistory />);

    expect(await screen.findByRole("heading", { name: "导出记录" })).toBeVisible();
    expect(screen.getByText("仅已选择")).toBeVisible();
    expect(screen.getByText("2 条搜索结果 · 1 条拆解")).toBeVisible();
    expect(screen.getByText("C:\\Exports\\雷达.xlsx")).toBeVisible();
    expect(screen.queryByText(/prompt|transcript/i)).not.toBeInTheDocument();
  });
});
