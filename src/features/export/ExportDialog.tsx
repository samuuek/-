import { useEffect, useMemo, useState } from "react";

import type { ExportPreview } from "../../../electron/export/export-service";
import type { ExportScope } from "../../../electron/export/workbook-builder";

interface ExportDialogProps {
  open: boolean;
  selectedVideoKeys: string[];
  searchJobId?: string;
  onClose(): void;
  onSaved?(): void;
}

const EMPTY_PREVIEW = {
  counts: { results: 0, analyses: 0, trendingTopics: 0, trendingVideos: 0 },
  sheets: ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"],
  canSave: false,
} as const;

function errorCopy(error: unknown): string {
  if (error instanceof Error && error.message.includes("file-in-use")) {
    return "文件正在被占用，请关闭 Excel 后重试";
  }
  if (error instanceof Error && error.message.includes("snapshot-")) {
    return "导出预览已过期，已刷新请重试";
  }
  return "保存失败，请检查目标文件夹后重试";
}

export function ExportDialog({ open, selectedVideoKeys, searchJobId, onClose, onSaved }: ExportDialogProps) {
  const [scope, setScope] = useState<ExportScope>("current-filter");
  const [preview, setPreview] = useState<ExportPreview | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [previewRevision, setPreviewRevision] = useState(0);
  const selectedKey = selectedVideoKeys.join("\u0000");
  const request = useMemo(() => ({
    scope,
    ...(searchJobId === undefined ? {} : { searchJobId }),
    selectedVideoKeys: scope === "selected-only" ? selectedVideoKeys : [],
  }), [scope, searchJobId, selectedKey]);

  useEffect(() => {
    if (open) setMessage(null);
  }, [open, request]);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setPreview(null);
    setPreviewError(false);
    const bridge = window.radar.export;
    if (bridge === undefined) {
      setPreviewError(true);
      return;
    }
    void bridge.preview(request).then(
      (value) => { if (current) setPreview(value); },
      () => { if (current) setPreviewError(true); },
    );
    return () => { current = false; };
  }, [open, request, previewRevision]);

  if (!open) return null;
  const shown = preview ?? EMPTY_PREVIEW;
  const emptySelection = scope === "selected-only" && selectedVideoKeys.length === 0;
  const canSave = !saving && !previewError && preview?.canSave === true && !emptySelection;

  const save = async () => {
    const bridge = window.radar.export;
    if (bridge === undefined || !canSave) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await bridge.save({ ...request, snapshotToken: preview.snapshotToken });
      if (result.status === "saved") {
        setMessage(`已保存 ${result.recordCount} 条结果\n${result.path}`);
        setPreview(null);
        onSaved?.();
      } else if (result.status === "saved-with-warning") {
        setMessage(`文件已保存，但未能写入导出记录\n${result.path}`);
        setPreview(null);
        onSaved?.();
      } else {
        setPreviewRevision((value) => value + 1);
      }
    } catch (error) {
      setMessage(errorCopy(error));
      setPreviewRevision((value) => value + 1);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="export-overlay" role="presentation">
      <section className="export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-dialog-title">
        <header><div><p>EXCEL 工作簿</p><h2 id="export-dialog-title">导出 Excel</h2></div><button type="button" aria-label="关闭导出窗口" disabled={saving} onClick={onClose}>×</button></header>
        <fieldset className="export-scope" disabled={saving}><legend>导出范围</legend>
          <label><input type="radio" name="export-scope" checked={scope === "current-filter"} onChange={() => setScope("current-filter")} />当前筛选结果</label>
          <label><input type="radio" name="export-scope" checked={scope === "selected-only"} onChange={() => setScope("selected-only")} />仅导出已选择</label>
        </fieldset>
        {emptySelection && <p className="export-warning" role="note">请先选择至少一条视频结果</p>}
        {previewError && <p className="export-warning" role="alert">无法读取导出预览，请稍后重试</p>}
        <div className="export-counts" aria-label="导出内容统计">
          <strong>{shown.counts.results} 条搜索结果</strong><span>{shown.counts.analyses} 条视频拆解</span>
          <span>{shown.counts.trendingTopics} 条热门话题</span><span>{shown.counts.trendingVideos} 条热门视频</span>
        </div>
        <div className="export-sheets"><h3>将生成 5 张工作表</h3><ul>{shown.sheets.map((sheet) => <li key={sheet}>{sheet}</li>)}</ul></div>
        {message !== null && <p className="export-message" role="status">{message.split("\n").map((line) => <span key={line}>{line}</span>)}</p>}
        <footer><button className="secondary-button" type="button" disabled={saving} onClick={onClose}>取消</button><button className="primary-button" type="button" disabled={!canSave} onClick={() => void save()}>{saving ? "正在保存…" : "保存 Excel"}</button></footer>
      </section>
    </div>
  );
}
