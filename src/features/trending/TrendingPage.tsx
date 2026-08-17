import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { TrendingLimit, TrendingRequest, TrendingScope, TrendingVideo, TrendingWindow } from "../../domain/trending";
import type { TrendingSnapshot } from "../../services/trending-service";
import { TrendingControls } from "./TrendingControls";
import { TopicCard } from "./TopicCard";
import { TrendingVideoCard } from "./TrendingVideoCard";

interface TrendingPageProps {
  onSearchTopic(topic: string): void;
  currentSearchJobId?: string;
}

type OffsetResolver = (parts: { year: number; monthIndex: number; day: number; end: boolean }) => number;

export function localDateBoundaryIso(
  date: string,
  end: boolean,
  resolveOffset: OffsetResolver = ({ year, monthIndex, day, end: atEnd }) => new Date(year, monthIndex, day, atEnd ? 23 : 0, atEnd ? 59 : 0, atEnd ? 59 : 0, atEnd ? 999 : 0).getTimezoneOffset(),
): string {
  const [year, month, day] = date.split("-").map(Number);
  const monthIndex = month - 1;
  const hour = end ? 23 : 0;
  const minute = end ? 59 : 0;
  const second = end ? 59 : 0;
  const millisecond = end ? 999 : 0;
  const offsetMinutes = resolveOffset({ year, monthIndex, day, end });
  return new Date(Date.UTC(year, monthIndex, day, hour, minute, second, millisecond) + offsetMinutes * 60_000).toISOString();
}

export function sameTrendingRequest(left: TrendingRequest, right: TrendingRequest): boolean {
  return left.scope === right.scope
    && left.window === right.window
    && left.startAt === right.startAt
    && left.endAt === right.endAt
    && left.limit === right.limit
    && left.searchJobId === right.searchJobId;
}

export function TrendingPage({ onSearchTopic, currentSearchJobId }: TrendingPageProps) {
  const bridge = window.radar?.trending;
  const [scope, setScope] = useState<TrendingScope>("all");
  const [windowOption, setWindowOption] = useState<TrendingWindow>("7d");
  const [limit, setLimit] = useState<TrendingLimit>(5);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [topicSearchJobId, setTopicSearchJobId] = useState(currentSearchJobId);
  const [snapshot, setSnapshot] = useState<TrendingSnapshot | null>(null);
  const [running, setRunning] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(bridge === undefined ? "热门发现暂不可用，请重新启动应用" : null);
  const [status, setStatus] = useState("读取最近一次热门结果…");
  const [analysisTarget, setAnalysisTarget] = useState<TrendingVideo | null>(null);
  const activeJobId = useRef<string | null>(null);
  const activeRequest = useRef<TrendingRequest | null>(null);
  const starting = useRef(false);
  const pendingProgress = useRef(new Map<string, Parameters<NonNullable<typeof bridge>["onProgress"]>[0] extends (event: infer T) => void ? T : never>());

  useEffect(() => {
    if (activeRequest.current === null) setTopicSearchJobId(currentSearchJobId);
  }, [currentSearchJobId, running]);

  const request = useMemo<TrendingRequest>(() => ({
    scope,
    window: windowOption,
    startAt: windowOption === "custom" && startDate !== "" ? localDateBoundaryIso(startDate, false) : null,
    endAt: windowOption === "custom" && endDate !== "" ? localDateBoundaryIso(endDate, true) : null,
    limit,
    ...(scope === "current-topic" && topicSearchJobId !== undefined ? { searchJobId: topicSearchJobId } : {}),
  }), [endDate, limit, scope, startDate, topicSearchJobId, windowOption]);

  const applyProgress = useCallback((event: Parameters<NonNullable<typeof bridge>["onProgress"]>[0] extends (value: infer T) => void ? T : never) => {
    if (event.error !== undefined) {
      setError("热门发现失败，请检查网络或平台状态后重试");
      setRunning(false);
      setJobId(null);
      activeJobId.current = null;
      activeRequest.current = null;
      return;
    }
    setStatus(event.progress.phase === "discovering"
      ? `${event.progress.platform === "douyin" ? "抖音" : event.progress.platform === "xiaohongshu" ? "小红书" : "本地"}：已收集 ${event.progress.collected} 条`
      : event.progress.phase === "ranking" ? "正在计算热门排名…" : event.progress.phase === "paused" ? "平台需要手动验证，已保留当前结果" : event.progress.phase === "cancelled" ? "刷新已取消，已保留当前结果" : "热门结果已更新");
    if (event.snapshot !== null) {
      setSnapshot(event.snapshot);
      setRunning(false);
      setJobId(null);
      activeJobId.current = null;
      activeRequest.current = null;
    }
  }, []);

  useEffect(() => {
    if (bridge === undefined) return;
    if (activeRequest.current !== null) return;
    let active = true;
    void bridge.latest(request).then((latest) => {
      if (!active || activeRequest.current !== null) return;
      setSnapshot(latest);
      setStatus(latest === null ? "尚无热门快照，点击刷新开始发现" : `更新于 ${new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(latest.capturedAt))}`);
    }).catch(() => {
      if (active) setError("无法读取热门快照，请稍后重试");
    });
    const remove = bridge.onProgress((event) => {
      if (activeJobId.current === null && starting.current) {
        pendingProgress.current.set(event.jobId, event);
        return;
      }
      if (event.jobId !== activeJobId.current
        || activeRequest.current === null
        || !sameTrendingRequest(event.request, activeRequest.current)) return;
      applyProgress(event);
    });
    return () => { active = false; remove(); };
  }, [applyProgress, bridge, request]);

  const discover = useCallback(async () => {
    setError(null);
    if (bridge === undefined) { setError("热门发现暂不可用，请重新启动应用"); return; }
    if (windowOption === "custom" && (startDate === "" || endDate === "")) { setError("请选择完整的开始和结束日期"); return; }
    if (windowOption === "custom" && startDate > endDate) { setError("结束日期不能早于开始日期"); return; }
    if (scope === "current-topic" && topicSearchJobId === undefined) { setError("请先完成一次主题搜索，再查看当前搜索主题热门"); return; }
    starting.current = true;
    setRunning(true);
    setStatus("正在启动热门发现…");
    try {
      const started = await bridge.discover(request);
      if (started.status === "started") {
        activeJobId.current = started.jobId;
        activeRequest.current = started.request;
        setJobId(started.jobId);
        const pending = pendingProgress.current.get(started.jobId);
        pendingProgress.current.clear();
        if (pending !== undefined
          && sameTrendingRequest(pending.request, activeRequest.current)) applyProgress(pending);
      } else if (started.status === "busy") {
        const busyRequest = started.request;
        if (!sameTrendingRequest(request, busyRequest)) {
          setRunning(false);
          setJobId(null);
          activeJobId.current = null;
          activeRequest.current = null;
          setStatus("已有其他条件的热门发现正在运行；请切回原条件后接管并取消，或等待完成");
          return;
        }
        activeJobId.current = started.activeJobId;
        activeRequest.current = busyRequest;
        setJobId(started.activeJobId);
        const pending = pendingProgress.current.get(started.activeJobId);
        pendingProgress.current.clear();
        if (pending !== undefined
          && sameTrendingRequest(pending.request, busyRequest)) applyProgress(pending);
        else {
          setRunning(true);
          setStatus("正在接管已运行的热门发现…");
        }
      } else {
        setRunning(false);
        setStatus("应用正在退出，无法刷新");
      }
    } catch {
      setRunning(false);
      setError("热门发现启动失败，请重试");
    } finally {
      starting.current = false;
    }
  }, [applyProgress, bridge, endDate, request, scope, startDate, topicSearchJobId, windowOption]);

  const cancel = useCallback(async () => {
    if (bridge === undefined || jobId === null) return;
    await bridge.cancel(jobId);
  }, [bridge, jobId]);

  if (analysisTarget !== null) {
    return <section className="analysis-handoff" aria-label="视频拆解准备">
      <button className="secondary-button" type="button" onClick={() => setAnalysisTarget(null)}>返回热门发现</button>
      <h2>视频拆解准备</h2>
      <p>已把这条热门视频交给本地分析流程。AI 拆解将在后续阶段接入。</p>
      <div className="analysis-handoff__record"><span>热门第 {analysisTarget.rank} 名 · 热度 {(analysisTarget.heatScore * 100).toFixed(1)}</span><strong>{analysisTarget.title}</strong><span>{analysisTarget.authorName}</span><a href={analysisTarget.canonicalUrl} target="_blank" rel="noreferrer">查看待拆解原视频</a></div>
    </section>;
  }

  const visibleTopics = snapshot?.topics.slice(0, limit) ?? [];
  const visibleVideos = snapshot?.videos.slice(0, limit) ?? [];
  return (
    <div className="trending-page">
      <header className="page-header"><div><h2>近期热门灵感</h2><p>从登录后公开可见的热门内容中，找到值得继续搜索和拆解的方向。</p></div></header>
      <TrendingControls scope={scope} window={windowOption} limit={limit} startDate={startDate} endDate={endDate} running={running} disabled={bridge === undefined} error={error} onScopeChange={(nextScope) => { setScope(nextScope); if (nextScope === "current-topic") setTopicSearchJobId(currentSearchJobId); }} onWindowChange={setWindowOption} onLimitChange={setLimit} onStartDateChange={setStartDate} onEndDateChange={setEndDate} onDiscover={() => void discover()} onCancel={() => void cancel()} />
      <p className="progress-strip" role="status">{status}</p>
      {snapshot?.status === "paused" && <p className="trending-partial" role="note">{snapshot.pausedPlatform === "douyin" ? "抖音" : "小红书"}需要手动验证；以下为已保存的部分结果。</p>}
      <section className="trending-section" aria-labelledby="trending-topics-title"><div className="trending-section__header"><div><p>TOP {limit}</p><h3 id="trending-topics-title">热门话题</h3></div><span>{visibleTopics.length} 个方向</span></div><div className="trending-grid">{visibleTopics.map((topic) => <TopicCard key={`${topic.rank}:${topic.name}`} topic={topic} onSearch={onSearchTopic} />)}</div>{visibleTopics.length === 0 && <div className="empty-state">刷新后，热门话题会显示在这里</div>}</section>
      <section className="trending-section" aria-labelledby="trending-videos-title"><div className="trending-section__header"><div><p>TOP {limit}</p><h3 id="trending-videos-title">热门视频</h3></div><span>{visibleVideos.length} 条视频</span></div><div className="trending-grid">{visibleVideos.map((video) => <TrendingVideoCard key={video.videoKey} video={video} onAnalyze={setAnalysisTarget} />)}</div>{visibleVideos.length === 0 && <div className="empty-state">刷新后，热门视频会显示在这里</div>}</section>
    </div>
  );
}
