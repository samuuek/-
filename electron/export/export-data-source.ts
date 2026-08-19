import type { TrendingSnapshot } from "../../src/services/trending-service";
import { videoStableKey, type SearchResultRecord } from "../../src/domain/video";
import type { CreateSearchJobInput, StoredVideoAnalysis, VideoResultPage } from "../db/video-repository";
import type { ExportSelection } from "./export-service";
import type { ExportInput } from "./workbook-builder";

interface VideoExportRepository {
  findLatestSearchJobId(): string | null;
  findSearchJobRequest(jobId: string): CreateSearchJobInput | null;
  listSearchJobResults(query: { jobId: string; limit: number; offset: number }): VideoResultPage;
  findLatestAnalysis(videoKey: string): StoredVideoAnalysis | null;
}

interface TrendingExportRepository { getMostRecent(): Pick<TrendingSnapshot, "request" | "topics" | "videos" | "capturedAt"> | null; }

export function createExportInputLoader({ videoRepository, trendingRepository }: {
  videoRepository: VideoExportRepository;
  trendingRepository: TrendingExportRepository;
}) {
  return async (selection: ExportSelection, generatedAt: string): Promise<ExportInput> => {
    const jobId = selection.searchJobId ?? videoRepository.findLatestSearchJobId();
    if (jobId === null) throw new Error("export-job-not-found");
    const request = videoRepository.findSearchJobRequest(jobId);
    if (request === null) throw new Error("export-job-not-found");
    const page = videoRepository.listSearchJobResults({ jobId, limit: 1_000, offset: 0 });
    let results: SearchResultRecord[] = page.items;
    if (selection.scope === "selected-only") {
      const selected = new Set(selection.selectedVideoKeys);
      results = results.filter((record) => selected.has(videoStableKey(record)));
      if (results.length !== selected.size) throw new Error("export-selection-mismatch");
    }
    const analyses = results.map((record) => videoRepository.findLatestAnalysis(videoStableKey(record)))
      .filter((analysis): analysis is StoredVideoAnalysis => analysis !== null);
    const trending = trendingRepository.getMostRecent();
    return {
      results,
      analyses,
      searchConditions: { query: request.query, hashtags: request.hashtags, ...request.filters },
      trendingTopics: trending?.topics ?? [],
      trendingVideos: trending?.videos ?? [],
      trendingContext: trending === null
        ? { scope: "all", window: "7d", capturedAt: generatedAt }
        : { scope: trending.request.scope, window: trending.request.window, capturedAt: trending.capturedAt },
      scope: selection.scope,
      generatedAt,
    };
  };
}
