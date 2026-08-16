import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_FILTERS } from "../../domain/filters";
import { videoStableKey, type SearchFilters, type VideoRecord } from "../../domain/video";
import type { SearchProgressEvent } from "../../types/radar-api";

export type ResultSort = "likes" | "followers" | "ratio" | "comments" | "publishedAt";

function compareNullable(left: number | null, right: number | null): number {
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

function ratio(video: VideoRecord): number | null {
  if (video.likes === null || video.followers === null || video.followers <= 0) return null;
  return video.likes / video.followers;
}

function sortVideos(records: readonly VideoRecord[], sort: ResultSort): VideoRecord[] {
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

export function useSearchStore() {
  const [searchText, setSearchText] = useState("");
  const [filters, setFilters] = useState<SearchFilters>({ ...DEFAULT_FILTERS });
  const [records, setRecords] = useState<VideoRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [sort, setSort] = useState<ResultSort>("likes");
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [jobId, setJobId] = useState<string | null>(null);
  const [progressText, setProgressText] = useState("等待搜索");
  const [running, setRunning] = useState(false);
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
    setProgressText(
      event.cancelled
        ? "搜索已取消，已保留当前结果"
        : `${platform}：已读取 ${event.progress.scanned} 条，找到 ${event.progress.matched} 条`,
    );
    void refreshResults(event.jobId);
    if (event.done) {
      setRunning(false);
      setJobId(null);
      activeJobId.current = null;
    }
  }, [refreshResults]);

  useEffect(() => {
    void refreshResults();
    return window.radar.search.onProgress((event) => {
      if (activeJobId.current === null && starting.current) {
        pendingProgress.current.set(event.jobId, event);
        return;
      }
      if (event.jobId !== activeJobId.current) return;
      applyProgress(event);
    });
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
    setRecords([]);
    setTotal(0);
    setPage(1);
    const terms = parseSearchText(searchText);
    try {
      const started = await window.radar.search.start({ ...terms, filters });
      activeJobId.current = started.jobId;
      setJobId(started.jobId);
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
  }, [applyProgress, filters, refreshResults, searchText]);

  const cancel = useCallback(async () => {
    if (jobId === null) return;
    await window.radar.search.cancel(jobId);
  }, [jobId]);

  const toggleSelected = useCallback((video: VideoRecord) => {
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
    toggleSelected,
    running,
    progressText,
    start,
    cancel,
  };
}
