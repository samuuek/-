import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_FILTERS } from "../../domain/filters";
import { videoStableKey, type SearchFilters, type SearchResultRecord } from "../../domain/video";
import type { SearchProgressEvent, SearchRecoveryNoticeState } from "../../types/radar-api";

export type ResultSort = "likes" | "followers" | "ratio" | "comments" | "publishedAt";

function compareNullable(left: number | null, right: number | null): number {
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

function ratio(video: SearchResultRecord): number | null {
  if (video.likes === null || video.followers === null || video.followers <= 0) return null;
  return video.likes / video.followers;
}

function sortVideos(records: readonly SearchResultRecord[], sort: ResultSort): SearchResultRecord[] {
  return [...records].sort((left, right) => {
    if (sort === "publishedAt") {
      return compareNullable(
        left.publishedAt === null ? null : Date.parse(left.publishedAt),
        right.publishedAt === null ? null : Date.parse(right.publishedAt),
      );
    }
    if (sort === "followers") return compareNullable(left.followers, right.followers);
    if (sort === "ratio") return compareNullable(ratio(left), ratio(right));
    if (sort === "comments") return compareNullable(left.comments, right.comments);
    return compareNullable(left.likes, right.likes);
  });
}

function parseSearchText(value: string): { query: string; hashtags: string[] } {
  const hashtags = [...value.matchAll(/#([^#\s]+)/g)].map((match) => match[1]);
  return {
    query: value.replace(/#([^#\s]+)/g, " ").replace(/\s+/g, " ").trim(),
    hashtags,
  };
}

export function useSearchStore(initialSearchText = "", onSearchJobStarted?: (jobId: string) => void) {
  const [searchText, setSearchText] = useState(initialSearchText);
  const [filters, setFilters] = useState<SearchFilters>({ ...DEFAULT_FILTERS });
  const [records, setRecords] = useState<SearchResultRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [sort, setSort] = useState<ResultSort>("likes");
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [jobId, setJobId] = useState<string | null>(null);
  const [progressText, setProgressText] = useState("等待搜索");
  const [running, setRunning] = useState(false);
  const [recovery, setRecovery] = useState<SearchRecoveryNoticeState | null>(null);
  const activeJobId = useRef<string | null>(null);
  const starting = useRef(false);
  const pendingProgress = useRef(new Map<string, SearchProgressEvent>());

  const refreshResults = useCallback(async (jobId?: string) => {
    const next = await window.radar.search.listResults({ ...(jobId === undefined ? {} : { jobId }), limit: 1_000, offset: 0 });
    setRecords(next.items);
    setTotal(next.total);
  }, []);

  const applyProgress = useCallback((event: SearchProgressEvent) => {
    const platform = event.progress.platform === "douyin" ? "抖音" : "小红书";
    if (event.outcome === null) {
      setProgressText(`${platform}：已读取 ${event.progress.scanned} 条，找到 ${event.progress.matched} 条`);
    } else if (event.outcome.status === "completed") {
      setProgressText(`搜索完成：已读取 ${event.progress.scanned} 条，找到 ${event.progress.matched} 条`);
    } else if (event.outcome.status === "cancelled") {
      setProgressText("搜索已取消，已保留当前结果");
    } else if (event.outcome.status === "paused") {
      const pausedPlatform = event.outcome.reason.platform === "douyin" ? "抖音" : "小红书";
      const code = event.outcome.reason.code;
      setProgressText(code === "verification-required"
        ? `${pausedPlatform}需要手动验证，搜索已暂停`
        : `${pausedPlatform}登录已失效，搜索已暂停；请重新登录后重试`);
      setRecovery({
        jobId: event.jobId,
        platform: event.outcome.reason.platform,
        reason: code,
        scanned: event.progress.scanned,
        matched: event.progress.matched,
        preservedCount: event.progress.matched,
        pageUrl: event.outcome.reason.pageUrl ?? null,
        diagnostic: event.outcome.reason.diagnostic ?? `${event.outcome.reason.platform}-${code}`,
        resumable: true,
      });
    } else {
      const failedPlatform = event.outcome.reason.platform === "douyin" ? "抖音" : "小红书";
      setProgressText(`${failedPlatform}搜索失败，请检查网络或平台状态后重试`);
    }
    if (event.outcome !== null && event.outcome.status !== "paused") setRecovery(null);
    void refreshResults(event.jobId);
    if (event.outcome !== null) {
      setRunning(false);
      setJobId(null);
      activeJobId.current = null;
    }
  }, [refreshResults]);

  useEffect(() => {
    let active = true;
    void refreshResults();
    const getLatestRecovery = window.radar.search.getLatestRecovery;
    if (getLatestRecovery !== undefined) {
      void getLatestRecovery().then((latest) => {
        if (active && activeJobId.current === null && !starting.current) setRecovery(latest);
      }).catch(() => undefined);
    }
    const removeProgressListener = window.radar.search.onProgress((event) => {
      if (activeJobId.current === null && starting.current) {
        pendingProgress.current.set(event.jobId, event);
        return;
      }
      if (event.jobId !== activeJobId.current) return;
      applyProgress(event);
    });
    return () => {
      active = false;
      removeProgressListener();
    };
  }, [applyProgress, refreshResults]);

  const sortedRecords = useMemo(() => sortVideos(records, sort), [records, sort]);
  const pageCount = Math.max(1, Math.ceil(sortedRecords.length / pageSize));
  const visibleRecords = sortedRecords.slice((page - 1) * pageSize, page * pageSize);

  const updateFilters = useCallback((patch: Partial<SearchFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(1);
  }, []);

  const start = useCallback(async () => {
    if (starting.current || activeJobId.current !== null) return;
    starting.current = true;
    setRunning(true);
    setProgressText("正在检查平台登录状态…");
    const terms = parseSearchText(searchText);
    try {
      const started = await window.radar.search.start({ ...terms, filters });
      if (started.status === "busy") {
        setRunning(false);
        setProgressText("已有搜索正在运行，请等待完成或取消后重试");
        return;
      }
      if (started.status === "shutting-down") {
        setRunning(false);
        setProgressText("应用正在退出，无法开始新搜索");
        return;
      }
      setRecords([]);
      setTotal(0);
      setPage(1);
      setSelected(new Set());
      setRecovery(null);
      activeJobId.current = started.jobId;
      setJobId(started.jobId);
      onSearchJobStarted?.(started.jobId);
      const pending = pendingProgress.current.get(started.jobId);
      pendingProgress.current.clear();
      if (pending === undefined) void refreshResults(started.jobId);
      else applyProgress(pending);
    } catch {
      setRunning(false);
      setProgressText("搜索启动失败，请重试");
    } finally {
      starting.current = false;
    }
  }, [applyProgress, filters, onSearchJobStarted, refreshResults, searchText]);

  const resume = useCallback(async () => {
    if (recovery === null || !recovery.resumable || running || starting.current) return;
    starting.current = true;
    setRunning(true);
    setProgressText("正在确认平台登录与验证状态…");
    try {
      const resumed = await window.radar.search.resume(recovery.jobId);
      if (resumed.status === "busy") {
        setRunning(false);
        setProgressText("已有搜索正在运行，请等待完成或取消后重试");
        return;
      }
      if (resumed.status === "not-resumable") {
        setRunning(false);
        setProgressText("继续搜索失败，请确认登录或验证已完成后重试");
        return;
      }
      if (resumed.status === "shutting-down") {
        setRunning(false);
        setProgressText("应用正在退出，无法继续搜索");
        return;
      }
      activeJobId.current = resumed.jobId;
      setJobId(resumed.jobId);
      const pending = pendingProgress.current.get(resumed.jobId);
      pendingProgress.current.clear();
      if (pending === undefined) void refreshResults(resumed.jobId);
      else applyProgress(pending);
    } catch {
      setRunning(false);
      setProgressText("继续搜索失败，请确认登录或验证已完成后重试");
    } finally {
      starting.current = false;
    }
  }, [applyProgress, recovery, refreshResults, running]);

  const openRecoveryWindow = useCallback(async () => {
    if (recovery === null) return;
    try {
      const result = await window.radar.search.openRecoveryWindow(recovery.jobId);
      if (result.status === "not-resumable") {
        setProgressText("验证窗口已失效，请重新开始搜索");
      }
    } catch {
      setProgressText("无法打开验证窗口，请重试");
    }
  }, [recovery]);

  const cancel = useCallback(async () => {
    if (jobId === null) return;
    await window.radar.search.cancel(jobId);
  }, [jobId]);

  const toggleSelected = useCallback((video: SearchResultRecord) => {
    const key = videoStableKey(video);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  return {
    searchText,
    setSearchText,
    filters,
    updateFilters,
    visibleRecords,
    total,
    sort,
    setSort,
    pageSize,
    setPageSize: (size: number) => {
      setPageSize(size);
      setPage(1);
    },
    page,
    setPage,
    pageCount,
    selected,
    jobId,
    toggleSelected,
    running,
    progressText,
    recovery,
    openRecoveryWindow,
    start,
    resume,
    cancel,
  };
}
