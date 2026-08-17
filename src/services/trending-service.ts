import { z } from "zod";

import { ConnectorPauseError } from "../../electron/browser/browser-policy";
import type { VideoResultPage } from "../../electron/db/video-repository";
import type { TrendingConnector } from "../connectors/trending-connector";
import type {
  TrendingRequest,
  TrendingTopic,
  TrendingVideo,
  TrendingVideoCandidate,
} from "../domain/trending";
import type { Platform, SearchResultRecord, VideoRecord } from "../domain/video";
import { videoStableKey } from "../domain/video";
import { aggregateTrendingTopics, rankTrendingVideos } from "./trending-ranking";

const platformSchema = z.enum(["douyin", "xiaohongshu"]);
const isoDateTimeSchema = z.string().datetime({ offset: true });

export const trendingRequestSchema = z.object({
  scope: z.enum(["all", "douyin", "xiaohongshu", "current-topic"]).default("all"),
  window: z.enum(["24h", "7d", "30d", "custom"]).default("7d"),
  startAt: isoDateTimeSchema.nullable().default(null),
  endAt: isoDateTimeSchema.nullable().default(null),
  limit: z.union([z.literal(5), z.literal(10), z.literal(20)]).default(5),
  searchJobId: z.string().trim().min(1).max(200).optional(),
}).strict().superRefine((request, context) => {
  if (request.scope === "current-topic" && request.searchJobId === undefined) {
    context.addIssue({ code: "custom", path: ["searchJobId"], message: "Current-topic discovery requires a search job" });
  }
  if (request.scope !== "current-topic" && request.searchJobId !== undefined) {
    context.addIssue({ code: "custom", path: ["searchJobId"], message: "Search jobs are only valid for current-topic discovery" });
  }
  if (request.window === "custom") {
    if (request.startAt === null || request.endAt === null) {
      context.addIssue({ code: "custom", path: ["startAt"], message: "Custom discovery requires both dates" });
    } else if (Date.parse(request.startAt) > Date.parse(request.endAt)) {
      context.addIssue({ code: "custom", path: ["endAt"], message: "Custom discovery end must not precede start" });
    }
  } else if (request.startAt !== null || request.endAt !== null) {
    context.addIssue({ code: "custom", path: ["startAt"], message: "Explicit dates require the custom window" });
  }
});

export function parseTrendingRequest(input: unknown): TrendingRequest {
  return trendingRequestSchema.parse(input) as TrendingRequest;
}

export type TrendingSnapshotStatus = "completed" | "paused" | "cancelled";
export const TRENDING_RANKING_VERSION = "trending-ranking-v1" as const;
export const LEGACY_TRENDING_RANKING_VERSION = "trending-ranking-v1-legacy-top-n" as const;
export type TrendingAlgorithmVersion = typeof TRENDING_RANKING_VERSION | typeof LEGACY_TRENDING_RANKING_VERSION;

export interface NewTrendingSnapshot {
  request: TrendingRequest;
  status: TrendingSnapshotStatus;
  pausedPlatform: Platform | null;
  connectorVersions: Partial<Record<Platform, string>>;
  algorithmVersion: typeof TRENDING_RANKING_VERSION;
  candidateInputs: TrendingVideoCandidate[];
  videos: TrendingVideo[];
  topics: TrendingTopic[];
  capturedAt: string;
}

export interface TrendingSnapshot extends Omit<NewTrendingSnapshot, "algorithmVersion"> {
  id: string;
  algorithmVersion: TrendingAlgorithmVersion;
}

const completenessSchema = z.object({
  available: z.number().int().nonnegative(),
  expected: z.number().int().nonnegative(),
  ratio: z.number().finite().min(0).max(1),
}).strict().superRefine((value, context) => {
  if (value.available > value.expected) {
    context.addIssue({ code: "custom", path: ["available"], message: "Available metrics cannot exceed expected metrics" });
  }
});

const nullableMetricSchema = z.number().finite().nonnegative().nullable();
const videoRecordShape = {
  platform: platformSchema,
  platformVideoId: z.string().nullable(),
  canonicalUrl: z.string().url(),
  authorPlatformId: z.string().nullable(),
  authorName: z.string(),
  authorUrl: z.string().url(),
  title: z.string(),
  body: z.string().nullable(),
  contentType: z.string().nullable(),
  hashtags: z.array(z.string()),
  publishedAt: isoDateTimeSchema.nullable(),
  followers: nullableMetricSchema,
  likes: nullableMetricSchema,
  comments: nullableMetricSchema,
  collections: nullableMetricSchema,
  shares: nullableMetricSchema,
  capturedAt: isoDateTimeSchema,
};

const normalizedMetricsSchema = z.object({
  likes: z.number().finite().min(0).max(1).nullable(),
  comments: z.number().finite().min(0).max(1).nullable(),
  likeFollowerRatio: z.number().finite().min(0).max(1).nullable(),
  freshness: z.number().finite().min(0).max(1).nullable(),
}).strict();

const trendingVideoSchema = z.object({
  ...videoRecordShape,
  videoKey: z.string().min(1),
  rank: z.number().int().positive(),
  likeFollowerRatio: nullableMetricSchema,
  freshness: z.number().finite().min(0).max(1).nullable(),
  normalizedMetrics: normalizedMetricsSchema,
  heatScore: z.number().finite().nonnegative(),
  completeness: completenessSchema,
}).strict();

const trendingCandidateSchema = z.object({
  ...videoRecordShape,
  windowHours: z.number().finite().positive(),
}).strict();

const trendingTopicSchema = z.object({
  rank: z.number().int().positive(),
  name: z.string().min(1),
  platforms: z.array(platformSchema).min(1).max(2),
  relatedVideoCount: z.number().int().positive(),
  totalVisibleInteractions: nullableMetricSchema,
  trend: z.number().finite().nullable(),
  heatScore: z.number().finite().nonnegative(),
  completeness: completenessSchema,
}).strict();

const connectorVersionsSchema = z.object({
  douyin: z.string().min(1).max(200).optional(),
  xiaohongshu: z.string().min(1).max(200).optional(),
}).strict();

const trendingSnapshotBodySchema = z.object({
  request: trendingRequestSchema,
  status: z.enum(["completed", "paused", "cancelled"]),
  pausedPlatform: platformSchema.nullable(),
  connectorVersions: connectorVersionsSchema,
  algorithmVersion: z.enum([TRENDING_RANKING_VERSION, LEGACY_TRENDING_RANKING_VERSION]),
  candidateInputs: z.array(trendingCandidateSchema).max(1_000),
  videos: z.array(trendingVideoSchema).max(20),
  topics: z.array(trendingTopicSchema).max(20),
  capturedAt: isoDateTimeSchema,
}).strict();

export const newTrendingSnapshotSchema = trendingSnapshotBodySchema.extend({
  algorithmVersion: z.literal(TRENDING_RANKING_VERSION),
}).strict();

export const trendingSnapshotSchema = trendingSnapshotBodySchema.extend({
  id: z.string().uuid(),
}).strict();

export const legacyTrendingSnapshotSchema = trendingSnapshotBodySchema.omit({
  algorithmVersion: true,
  candidateInputs: true,
}).extend({
  id: z.string().uuid(),
}).strict();

export interface TrendingSnapshotStore {
  saveSnapshot(snapshot: NewTrendingSnapshot): TrendingSnapshot;
}

export interface SearchJobVideoSource {
  listSearchJobResults(query: { jobId: string; limit: number; offset: number }): VideoResultPage;
}

export interface TrendingProgress {
  platform: Platform | null;
  phase: "discovering" | "ranking" | "completed" | "paused" | "cancelled";
  collected: number;
}

export type TrendingProgressListener = (progress: TrendingProgress) => void;

function abortError(): Error {
  const error = new Error("Trending discovery aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

export function trendingWindowHours(request: TrendingRequest): number {
  if (request.window === "24h") return 24;
  if (request.window === "7d") return 7 * 24;
  if (request.window === "30d") return 30 * 24;
  const duration = (Date.parse(request.endAt!) - Date.parse(request.startAt!)) / 3_600_000;
  return Math.max(duration, Number.EPSILON);
}

function asVideoRecord(record: SearchResultRecord): VideoRecord {
  const { matchType: _matchType, matchedTerms: _matchedTerms, ...video } = record;
  return video;
}

function selectedPlatforms(request: TrendingRequest): Platform[] {
  if (request.scope === "douyin" || request.scope === "xiaohongshu") return [request.scope];
  return ["douyin", "xiaohongshu"];
}

function isInsideWindow(record: VideoRecord, request: TrendingRequest, reference: Date): boolean {
  if (record.publishedAt === null) return false;
  const publishedAt = Date.parse(record.publishedAt);
  if (!Number.isFinite(publishedAt)) return false;
  if (request.window === "custom") {
    return publishedAt >= Date.parse(request.startAt!) && publishedAt <= Date.parse(request.endAt!);
  }
  const endAt = reference.getTime();
  const startAt = endAt - trendingWindowHours(request) * 3_600_000;
  return publishedAt >= startAt && publishedAt <= endAt;
}

export class TrendingService {
  constructor(
    private readonly connectors: readonly TrendingConnector[],
    private readonly snapshots: TrendingSnapshotStore,
    private readonly localVideos: SearchJobVideoSource,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async discover(
    input: unknown,
    signal: AbortSignal,
    onProgress?: TrendingProgressListener,
  ): Promise<TrendingSnapshot> {
    const request = parseTrendingRequest(input);
    const capturedAt = this.now();
    const scoreReference = request.window === "custom" ? new Date(request.endAt!) : capturedAt;
    const records = new Map<string, VideoRecord>();
    const connectorVersions: Partial<Record<Platform, string>> = {};
    let currentPlatform: Platform | null = null;
    let status: TrendingSnapshotStatus = "completed";
    let pausedPlatform: Platform | null = null;
    const emit = (phase: TrendingProgress["phase"]) => onProgress?.({
      platform: currentPlatform,
      phase,
      collected: records.size,
    });
    const collect = (record: VideoRecord) => {
      if (!isInsideWindow(record, request, scoreReference)) return;
      const key = videoStableKey(record);
      if (!records.has(key)) records.set(key, record);
    };

    try {
      throwIfAborted(signal);
      if (request.scope === "current-topic") {
        const pageSize = 200;
        for (let offset = 0; ; offset += pageSize) {
          throwIfAborted(signal);
          const page = this.localVideos.listSearchJobResults({
            jobId: request.searchJobId!,
            limit: pageSize,
            offset,
          });
          for (const item of page.items) {
            throwIfAborted(signal);
            const video = asVideoRecord(item);
            collect(video);
            connectorVersions[video.platform] = "local-search-job";
            emit("discovering");
          }
          if (offset + page.items.length >= page.total || page.items.length === 0) break;
        }
      } else {
        for (const platform of selectedPlatforms(request)) {
          throwIfAborted(signal);
          const connector = this.connectors.find((item) => item.platform === platform);
          if (connector === undefined) throw new Error(`Missing trending connector for ${platform}`);
          currentPlatform = platform;
          connectorVersions[platform] = connector.version;
          emit("discovering");
          for await (const record of connector.discover(request, signal)) {
            throwIfAborted(signal);
            collect(record);
            emit("discovering");
          }
        }
      }
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        status = "cancelled";
      } else if (error instanceof ConnectorPauseError) {
        status = "paused";
        pausedPlatform = error.metadata?.platform ?? currentPlatform;
      } else {
        throw error;
      }
    }

    if (status === "completed" && signal.aborted) status = "cancelled";
    if (status === "completed") {
      emit("ranking");
      if (signal.aborted) status = "cancelled";
    }
    const candidates: TrendingVideoCandidate[] = [...records.values()].map((record) => ({
      ...record,
      windowHours: trendingWindowHours(request),
    }));
    const ranked = rankTrendingVideos(candidates, scoreReference);
    if (signal.aborted) status = "cancelled";
    const snapshot = this.snapshots.saveSnapshot(newTrendingSnapshotSchema.parse({
      request,
      status,
      pausedPlatform,
      connectorVersions,
      algorithmVersion: TRENDING_RANKING_VERSION,
      candidateInputs: candidates,
      videos: ranked.slice(0, request.limit),
      topics: aggregateTrendingTopics(ranked).slice(0, request.limit),
      capturedAt: capturedAt.toISOString(),
    }) as NewTrendingSnapshot);
    emit(status === "completed" ? "completed" : status);
    return snapshot;
  }
}
