import type { VideoRepository } from "../../electron/db/video-repository";
import { matchesSearchFilters } from "../domain/filters";
import type { Platform, SearchMatchMetadata, VideoRecord } from "../domain/video";
import type {
  PlatformConnector,
  SearchDiagnosticCode,
  SearchProgress,
  SearchRecoveryCheckpoint,
  SearchRequest,
  SearchTerminalOutcome,
} from "../connectors/platform-connector";
import { ConnectorPauseError } from "../../electron/browser/browser-policy";
import type { SearchJobResultState } from "../../electron/db/video-repository";

export interface SearchSummary {
  scanned: number;
  matched: number;
  completedPlatforms: Platform[];
  pausedPlatforms: Platform[];
  outcome: SearchTerminalOutcome;
  recovery: SearchRecoveryCheckpoint | null;
}

export interface SearchResumeContext {
  startedAt: Date;
  recovery: SearchRecoveryCheckpoint;
  existingResults: SearchJobResultState[];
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

function validateResumeContext(request: SearchRequest, resume: SearchResumeContext): void {
  const { recovery, existingResults } = resume;
  if (!recovery.resumable || !request.filters.platforms.includes(recovery.platform)) {
    throw new Error("Resume platform is not resumable for this request");
  }
  if (
    recovery.resumeCursor.platform !== recovery.platform
    || recovery.platformStates[recovery.platform] !== "paused"
  ) {
    throw new Error("Resume cursor platform state is invalid");
  }
  for (const platform of recovery.completedPlatforms) {
    if (!request.filters.platforms.includes(platform) || recovery.platformStates[platform] !== "completed") {
      throw new Error("Completed platform state is invalid");
    }
  }
  const currentResults = existingResults.filter((result) => result.platform === recovery.platform);
  const currentMatched = currentResults.filter((result) => result.matched).length;
  if (
    recovery.resumeCursor.uniqueScanned !== currentResults.length
    || recovery.resumeCursor.uniqueMatched !== currentMatched
    || recovery.resumeCursor.uniqueScanned > request.filters.perPlatformLimit
  ) {
    throw new Error("Resume cursor counts do not match stored results");
  }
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
    resume?: SearchResumeContext,
  ): Promise<SearchSummary> {
    if (!hasSearchTerm(request)) throw new Error("A query or hashtag is required");
    if (resume !== undefined) validateResumeContext(request, resume);

    const startedAt = resume?.startedAt ?? this.now();
    const resultState = new Map<number, { platform: Platform; matched: boolean }>(
      (resume?.existingResults ?? []).map((result) => [result.videoId, {
        platform: result.platform,
        matched: result.matched,
      }]),
    );
    let scanned = resultState.size;
    let matched = [...resultState.values()].filter((result) => result.matched).length;
    const completedPlatforms: Platform[] = [...new Set(resume?.recovery.completedPlatforms ?? [])];
    const pausedPlatforms: Platform[] = [];
    const perPlatformScanned: Record<Platform, number> = { douyin: 0, xiaohongshu: 0 };
    const perPlatformMatched: Record<Platform, number> = { douyin: 0, xiaohongshu: 0 };
    for (const result of resultState.values()) {
      perPlatformScanned[result.platform] += 1;
      if (result.matched) perPlatformMatched[result.platform] += 1;
    }
    const platformStates: SearchRecoveryCheckpoint["platformStates"] = resume === undefined
      ? {
          douyin: request.filters.platforms.includes("douyin") ? "pending" : "skipped",
          xiaohongshu: request.filters.platforms.includes("xiaohongshu") ? "pending" : "skipped",
        }
      : { ...resume.recovery.platformStates };
    for (const platform of completedPlatforms) platformStates[platform] = "completed";
    let currentPlatform = resume?.recovery.resumeCursor.platform
      ?? request.filters.platforms.find((platform) => !completedPlatforms.includes(platform))
      ?? request.filters.platforms[0];
    const emit = (platform: Platform, phase: SearchProgress["phase"], reason?: SearchProgress["reason"]) => {
      onProgress?.({ platform, phase, scanned, matched, ...(reason === undefined ? {} : { reason }) });
    };
    const summary = (
      outcome: SearchTerminalOutcome,
      recovery: SearchRecoveryCheckpoint | null = null,
    ): SearchSummary => ({
      scanned,
      matched,
      completedPlatforms,
      pausedPlatforms,
      outcome,
      recovery,
    });
    const defaultDiagnostic = (
      platform: Platform,
      reason: "login-expired" | "verification-required" | "unsupported-page" | "platform-error",
    ): SearchDiagnosticCode => `${platform}-${reason}` as SearchDiagnosticCode;
    const recoveryFor = (
      platform: Platform,
      stopReason: SearchRecoveryCheckpoint["stopReason"],
      diagnostic: SearchDiagnosticCode,
      pageUrl: string | null,
    ): SearchRecoveryCheckpoint => ({
      platform,
      resumeCursor: {
        platform,
        uniqueScanned: perPlatformScanned[platform],
        uniqueMatched: perPlatformMatched[platform],
      },
      completedPlatforms: [...completedPlatforms],
      platformStates: { ...platformStates },
      stopReason,
      pageUrl,
      diagnostic,
      resumable: stopReason === "login-expired" || stopReason === "verification-required",
    });

    try {
      for (const connector of this.connectors) {
        if (!request.filters.platforms.includes(connector.platform)) continue;
        if (completedPlatforms.includes(connector.platform)) continue;
        currentPlatform = connector.platform;
        platformStates[connector.platform] = "running";
        throwIfAborted(signal);
        emit(connector.platform, "checking-login");
        const loginState = await connector.checkLogin(signal);
        throwIfAborted(signal);
        if (loginState === "expired") {
          pausedPlatforms.push(connector.platform);
          platformStates[connector.platform] = "paused";
          const reason = {
            code: "login-expired" as const,
            platform: connector.platform,
            diagnostic: defaultDiagnostic(connector.platform, "login-expired"),
            pageUrl: null,
          };
          emit(connector.platform, "paused", reason);
          return summary(
            { status: "paused", reason },
            recoveryFor(connector.platform, "login-expired", reason.diagnostic, null),
          );
        }

        emit(connector.platform, "searching");
        const cursor = resume?.recovery.resumeCursor.platform === connector.platform
          ? {
              ...resume.recovery.resumeCursor,
              seenKeys: resume.existingResults
                .filter((result) => result.platform === connector.platform)
                .map((result) => result.stableKey),
            }
          : undefined;
        const records = connector.search(request, signal, cursor)[Symbol.asyncIterator]();
        try {
          while (perPlatformScanned[connector.platform] < request.filters.perPlatformLimit) {
            throwIfAborted(signal);
            const next = await records.next();
            if (next.done) break;

            const record = next.value;
            const videoId = this.repository.upsertVideo(record);
            const matchedFilters = matchesSearchFilters(record, request.filters, startedAt);
            const existing = resultState.get(videoId);
            if (existing === undefined) {
              resultState.set(videoId, { platform: connector.platform, matched: matchedFilters });
              scanned += 1;
              perPlatformScanned[connector.platform] += 1;
              if (matchedFilters) {
                matched += 1;
                perPlatformMatched[connector.platform] += 1;
              }
            } else if (matchedFilters && !existing.matched) {
              existing.matched = true;
              matched += 1;
              perPlatformMatched[existing.platform] += 1;
            }
            onRecord?.(record, matchedFilters, videoId, classifySearchMatch(record, request));
            emit(connector.platform, "searching");
          }
        } finally {
          if (records.return !== undefined) await records.return();
        }

        completedPlatforms.push(connector.platform);
        platformStates[connector.platform] = "completed";
        emit(connector.platform, "complete");
      }
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        const reason = { code: "cancelled-by-user" as const };
        emit(currentPlatform, "cancelled", reason);
        return summary({ status: "cancelled", reason }, null);
      }
      if (error instanceof ConnectorPauseError) {
        const diagnostic = error.metadata?.platform === currentPlatform
          ? error.metadata.diagnostic
          : defaultDiagnostic(currentPlatform, error.reason);
        const pageUrl = error.metadata?.platform === currentPlatform ? error.metadata.pageUrl : null;
        if (error.reason === "login-expired" || error.reason === "verification-required") {
          platformStates[currentPlatform] = "paused";
          pausedPlatforms.push(currentPlatform);
          const reason = { code: error.reason, platform: currentPlatform, diagnostic, pageUrl };
          emit(currentPlatform, "paused", reason);
          return summary(
            { status: "paused", reason },
            recoveryFor(currentPlatform, error.reason, diagnostic, pageUrl),
          );
        }
        platformStates[currentPlatform] = "failed";
        const reason = { code: "platform-error" as const, platform: currentPlatform, diagnostic, pageUrl };
        emit(currentPlatform, "failed", reason);
        return summary(
          { status: "failed", reason },
          recoveryFor(currentPlatform, "unsupported-page", diagnostic, pageUrl),
        );
      }
      platformStates[currentPlatform] = "failed";
      const reason = {
        code: "platform-error" as const,
        platform: currentPlatform,
        diagnostic: defaultDiagnostic(currentPlatform, "platform-error"),
        pageUrl: null,
      };
      emit(currentPlatform, "failed", reason);
      return summary(
        { status: "failed", reason },
        recoveryFor(currentPlatform, "platform-error", reason.diagnostic, null),
      );
    }

    if (pausedPlatforms.length > 0) {
      const reason = { code: "login-expired" as const, platform: pausedPlatforms[0] };
      return summary({ status: "paused", reason });
    }
    return summary({ status: "completed", reason: null }, null);
  }
}
