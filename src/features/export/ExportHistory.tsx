import { useEffect, useState } from "react";

import type { ExportHistoryEntry } from "../../../electron/export/export-service";

export function ExportHistory() {
  const [history, setHistory] = useState<ExportHistoryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    const bridge = window.radar.export;
    if (bridge === undefined) {
      setFailed(true);
      return;
    }
    void bridge.listHistory().then(
      (items) => { if (current) setHistory(items); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, []);

  return (
    <section className="export-history">
      <header className="page-header"><div><h2>导出记录</h2><p>仅记录保存位置、范围和数量，不保存提示词或转写内容。</p></div></header>
      {failed ? <p className="empty-state" role="alert">暂时无法读取导出记录</p> : history === null ? <p className="empty-state">正在读取…</p> : history.length === 0 ? <p className="empty-state">还没有已保存的导出文件</p> : (
        <ol className="export-history-list">{history.map((entry) => <li key={entry.id}>
          <div><span>{entry.scope === "selected-only" ? "仅已选择" : "当前筛选"}</span><time dateTime={entry.generatedAt}>{new Date(entry.generatedAt).toLocaleString("zh-CN")}</time></div>
          <strong>{entry.counts.results} 条搜索结果 · {entry.counts.analyses} 条拆解</strong>
          <p>{entry.path}</p>
        </li>)}</ol>
      )}
    </section>
  );
}
