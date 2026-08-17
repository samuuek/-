import { useState } from "react";
import { videoStableKey, type VideoRecord } from "../../domain/video";
import { ResultList } from "./ResultList";
import { SearchControls } from "./SearchControls";
import { useSearchStore, type ResultSort } from "./search-store";
import { usePlatformAccountStatuses } from "../settings/PlatformAccounts";
import { SearchRecoveryNotice } from "./SearchRecoveryNotice";

export function SearchPage({ initialSearchText = "", onSearchJobStarted }: { initialSearchText?: string; onSearchJobStarted?(jobId: string): void }) {
  const store = useSearchStore(initialSearchText, onSearchJobStarted);
  const [analysisTarget, setAnalysisTarget] = useState<VideoRecord | null>(null);
  const accountState = usePlatformAccountStatuses();
  const platformStatuses = accountState.statuses;
  const statusLabel = (status: typeof platformStatuses.douyin) => status === "authenticated"
    ? "已登录"
    : status === "expired"
      ? "登录已失效"
      : status === "verification-required"
        ? "等待验证"
        : "未登录";

  if (analysisTarget !== null) {
    return (
      <section className="analysis-handoff" aria-label="视频拆解准备">
        <button className="secondary-button" type="button" onClick={() => setAnalysisTarget(null)}>返回搜索结果</button>
        <h2>视频拆解准备</h2>
        <p>已把这条视频交给本地分析流程。AI 拆解将在后续阶段接入。</p>
        <div className="analysis-handoff__record">
          <span>视频标识 {videoStableKey(analysisTarget)}</span>
          <strong>{analysisTarget.title}</strong>
          <span>{analysisTarget.authorName}</span>
          <a href={analysisTarget.canonicalUrl} target="_blank" rel="noreferrer">查看待拆解原视频</a>
        </div>
      </section>
    );
  }

  return (
    <div className="search-page">
      <header className="page-header">
        <div>
          <h2>找到下一条内容灵感</h2>
          <p>在已登录的平台中搜索公开可见内容，筛出真正值得研究的视频。</p>
        </div>
        <div className="login-status" aria-label="平台登录状态">
          <span><i />抖音 {statusLabel(platformStatuses.douyin)}</span>
          <span><i />小红书 {statusLabel(platformStatuses.xiaohongshu)}</span>
        </div>
      </header>

      <SearchControls
        searchText={store.searchText}
        onSearchTextChange={store.setSearchText}
        filters={store.filters}
        onFiltersChange={store.updateFilters}
        running={store.running}
        onStart={() => void store.start()}
        onCancel={() => void store.cancel()}
        platformStatuses={platformStatuses}
        platformStatusesLoaded={accountState.loaded}
      />

      {store.recovery !== null && (
        <SearchRecoveryNotice
          recovery={store.recovery}
          running={store.running}
          onResume={() => void store.resume()}
          onOpenRecovery={() => void store.openRecoveryWindow()}
        />
      )}

      <div className="progress-strip" role="status">{store.progressText}</div>

      <section className="results-toolbar" aria-label="结果工具栏">
        <strong>找到 {store.total} 条</strong>
        <span>已选择 {store.selected.size} 条</span>
        <label>排序<select aria-label="排序" value={store.sort} onChange={(event) => store.setSort(event.target.value as ResultSort)}><option value="likes">点赞数</option><option value="followers">粉丝数</option><option value="ratio">赞粉比</option><option value="comments">评论数</option><option value="publishedAt">发布时间</option></select></label>
        <label>每页<select aria-label="每页数量" value={store.pageSize} onChange={(event) => store.setPageSize(Number(event.target.value))}><option value="10">10</option><option value="20">20</option><option value="50">50</option></select></label>
        <button className="secondary-button" type="button" disabled={store.total === 0}>导出结果</button>
      </section>

      <ResultList
        videos={store.visibleRecords}
        selected={store.selected}
        onToggleSelected={store.toggleSelected}
        onAnalyze={setAnalysisTarget}
      />

      <nav className="pagination" aria-label="结果分页">
        <button type="button" onClick={() => store.setPage(Math.max(1, store.page - 1))} disabled={store.page === 1} aria-label="上一页">‹</button>
        <span>第 {store.page} / {store.pageCount} 页</span>
        <button type="button" onClick={() => store.setPage(Math.min(store.pageCount, store.page + 1))} disabled={store.page === store.pageCount} aria-label="下一页">›</button>
      </nav>
    </div>
  );
}
