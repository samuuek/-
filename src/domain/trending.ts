import type { Platform, VideoRecord } from "./video";

export type TrendingScope = "all" | Platform | "current-topic";
export type TrendingWindow = "24h" | "7d" | "30d" | "custom";
export type TrendingLimit = 5 | 10 | 20;

export interface TrendingRequest {
  scope: TrendingScope;
  window: TrendingWindow;
  startAt: string | null;
  endAt: string | null;
  limit: TrendingLimit;
  searchJobId?: string;
}

export interface DataCompleteness {
  available: number;
  expected: number;
  ratio: number;
}

export interface TrendingVideoCandidate extends VideoRecord {
  /** The selected discovery window used to calculate freshness. */
  windowHours: number;
}

export interface NormalizedTrendingMetrics {
  likes: number | null;
  comments: number | null;
  likeFollowerRatio: number | null;
  freshness: number | null;
}

export interface TrendingVideo extends VideoRecord {
  videoKey: string;
  rank: number;
  likeFollowerRatio: number | null;
  freshness: number | null;
  normalizedMetrics: NormalizedTrendingMetrics;
  heatScore: number;
  completeness: DataCompleteness;
}

export interface TrendingTopic {
  rank: number;
  name: string;
  platforms: Platform[];
  relatedVideoCount: number;
  totalVisibleInteractions: number | null;
  trend: number | null;
  heatScore: number;
  completeness: DataCompleteness;
}
