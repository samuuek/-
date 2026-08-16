import type { VideoRepository } from "../../electron/db/video-repository";
import { matchesSearchFilters } from "../domain/filters";
import type { Platform, VideoRecord } from "../domain/video";
import type { PlatformConnector, SearchProgress, SearchRequest } from "../connectors/platform-connector";

export interface SearchSummary {
  scanned: number;
  matched: number;
  completedPlatforms: Platform[];
  pausedPlatforms: Platform[];
  cancelled: boolean;
}

export type SearchProgressListener = (progress: SearchProgress) => void;
export type SearchRecordListener = (record: VideoRecord, matched: boolean, videoId: number) => void;

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) {
    return;
  }

  const error = new Error("Search aborted");
  error.name = "AbortError";
  throw error;
}

function hasSearchTerm(request: SearchRequest): boolean {
  return request.query.trim().length > 0 || request.hashtags.some((hashtag) => hashtag.trim().length > 0);
}

export class SearchService {
  constructor(
    private readonly connectors: readonly PlatformConnector[],
    private readonly repository: Pick<VideoRepository, "upsertVideo">,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async run(
    request: SearchRequest,
    signal: AbortSignal,
    onProgress?: SearchProgressListener,
    onRecord?: SearchRecordListener,
  ): Promise<SearchSummary> {
    if (!hasSearchTerm(request)) {
      throw new Error("A query or hashtag is required");
    }

    const startedAt = this.now();
    let scanned = 0;
    let matched = 0;
    const completedPlatforms: Platform[] = [];
    const pausedPlatforms: Platform[] = [];
    const emit = (platform: Platform, phase: SearchProgress["phase"]) => {
      onProgress?.({ platform, phase, scanned, matched });
    };
    const summary = (cancelled: boolean): SearchSummary => ({
      scanned,
      matched,
      completedPlatforms,
      pausedPlatforms,
      cancelled,
    });

    try {
      for (const connector of this.connectors) {
        if (!request.filters.platforms.includes(connector.platform)) {
          continue;
        }

        throwIfAborted(signal);
        emit(connector.platform, "checking-login");
        const loginState = await connector.checkLogin(signal);
        throwIfAborted(signal);
        if (loginState === "expired") {
          pausedPlatforms.push(connector.platform);
          emit(connector.platform, "paused");
          continue;
        }

        emit(connector.platform, "searching");
        let scannedForPlatform = 0;
        const records = connector.search(request, signal)[Symbol.asyncIterator]();
        try {
          while (scannedForPlatform < request.filters.perPlatformLimit) {
            throwIfAborted(signal);
            const next = await records.next();
            if (next.done) {
              break;
            }

            const record = next.value;
            const videoId = this.repository.upsertVideo(record);
            scanned += 1;
            scannedForPlatform += 1;
            const matchedFilters = matchesSearchFilters(record, request.filters, startedAt);
            if (matchedFilters) {
              matched += 1;
            }
            onRecord?.(record, matchedFilters, videoId);
            emit(connector.platform, "searching");
          }
        } finally {
          if (records.return !== undefined) {
            await records.return();
          }
        }

        completedPlatforms.push(connector.platform);
        emit(connector.platform, "complete");
      }
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        return summary(true);
      }
      throw error;
    }

    return summary(false);
  }
}
