import type { VideoRepository } from "../../electron/db/video-repository";
import { matchesSearchFilters } from "../domain/filters";
import type { Platform, SearchMatchMetadata, VideoRecord } from "../domain/video";
import type {
  PlatformConnector,
  SearchProgress,
  SearchRequest,
  SearchTerminalOutcome,
} from "../connectors/platform-connector";

export interface SearchSummary {
  scanned: number;
  matched: number;
  completedPlatforms: Platform[];
  pausedPlatforms: Platform[];
  outcome: SearchTerminalOutcome;
}

export type SearchProgressListener = (progress: SearchProgress) => void;
export type SearchRecordListener = (
  record: VideoRecord,
  matched: boolean,
  videoId: number,
  metadata: SearchMatchMetadata,
) => void;

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error("Search aborted");
  error.name = "AbortError";
  throw error;
}

function hasSearchTerm(request: SearchRequest): boolean {
  return request.query.trim().length > 0 || request.hashtags.some((hashtag) => hashtag.trim().length > 0);
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function classifySearchMatch(record: VideoRecord, request: SearchRequest): SearchMatchMetadata {
  const query = request.query.trim();
  const normalizedQuery = normalize(query);
  const directText = [record.title, record.body ?? "", record.authorName].map(normalize).join("\n");
  const directMatch = normalizedQuery.length > 0 && directText.includes(normalizedQuery);
  const recordHashtags = new Set(record.hashtags.map((hashtag) => normalize(hashtag.replace(/^#/, ""))));
  const requestedHashtagMatches = request.hashtags
    .map((hashtag) => hashtag.trim().replace(/^#/, ""))
    .filter((hashtag) => hashtag.length > 0 && recordHashtags.has(normalize(hashtag)))
    .map((hashtag) => `#${hashtag}`);
  const matchedHashtags = [...new Set([
    ...(normalizedQuery.length > 0 && recordHashtags.has(normalizedQuery) ? [`#${query}`] : []),
    ...requestedHashtagMatches,
  ])];
  const matchedTerms = [...(directMatch ? [query] : []), ...matchedHashtags];

  if (directMatch) return { matchType: "direct-topic", matchedTerms };
  if (matchedHashtags.length > 0) return { matchType: "hashtag", matchedTerms };
  return { matchType: "related", matchedTerms: [] };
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
    if (!hasSearchTerm(request)) throw new Error("A query or hashtag is required");

    const startedAt = this.now();
    let scanned = 0;
    let matched = 0;
    const completedPlatforms: Platform[] = [];
    const pausedPlatforms: Platform[] = [];
    const matchedVideoIds = new Set<number>();
    let currentPlatform = request.filters.platforms[0];
    const emit = (platform: Platform, phase: SearchProgress["phase"], reason?: SearchProgress["reason"]) => {
      onProgress?.({ platform, phase, scanned, matched, ...(reason === undefined ? {} : { reason }) });
    };
    const summary = (outcome: SearchTerminalOutcome): SearchSummary => ({
      scanned,
      matched,
      completedPlatforms,
      pausedPlatforms,
      outcome,
    });

    try {
      for (const connector of this.connectors) {
        if (!request.filters.platforms.includes(connector.platform)) continue;
        currentPlatform = connector.platform;
        throwIfAborted(signal);
        emit(connector.platform, "checking-login");
        const loginState = await connector.checkLogin(signal);
        throwIfAborted(signal);
        if (loginState === "expired") {
          pausedPlatforms.push(connector.platform);
          emit(connector.platform, "paused", { code: "login-expired", platform: connector.platform });
          continue;
        }

        emit(connector.platform, "searching");
        let scannedForPlatform = 0;
        const records = connector.search(request, signal)[Symbol.asyncIterator]();
        try {
          while (scannedForPlatform < request.filters.perPlatformLimit) {
            throwIfAborted(signal);
            const next = await records.next();
            if (next.done) break;

            const record = next.value;
            const videoId = this.repository.upsertVideo(record);
            scanned += 1;
            scannedForPlatform += 1;
            const matchedFilters = matchesSearchFilters(record, request.filters, startedAt);
            if (matchedFilters && !matchedVideoIds.has(videoId)) {
              matchedVideoIds.add(videoId);
              matched += 1;
            }
            onRecord?.(record, matchedFilters, videoId, classifySearchMatch(record, request));
            emit(connector.platform, "searching");
          }
        } finally {
          if (records.return !== undefined) await records.return();
        }

        completedPlatforms.push(connector.platform);
        emit(connector.platform, "complete");
      }
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        const reason = { code: "cancelled-by-user" as const };
        emit(currentPlatform, "cancelled", reason);
        return summary({ status: "cancelled", reason });
      }
      const reason = { code: "platform-error" as const, platform: currentPlatform };
      emit(currentPlatform, "failed", reason);
      return summary({ status: "failed", reason });
    }

    if (pausedPlatforms.length > 0) {
      const reason = { code: "login-expired" as const, platform: pausedPlatforms[0] };
      return summary({ status: "paused", reason });
    }
    return summary({ status: "completed", reason: null });
  }
}
