import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { VideoRepository } from "../db/video-repository";
import type {
  SearchProgress,
  SearchRequest,
  SearchTerminalOutcome,
} from "../../src/connectors/platform-connector";
import type { SearchService } from "../../src/services/search-service";
import type { SearchResumeContext } from "../../src/services/search-service";

export const SEARCH_CHANNELS = {
  start: "radar:search:start",
  resume: "radar:search:resume",
  cancel: "radar:search:cancel",
  latestRecovery: "radar:search:latest-recovery",
  listResults: "radar:search:list-results",
  progress: "radar:search:progress",
} as const;

const platformSchema = z.enum(["douyin", "xiaohongshu"]);
const nullableCountSchema = z.number().finite().nonnegative().nullable();
const searchRequestSchema = z.object({
  query: z.string().max(200),
  hashtags: z.array(z.string().trim().min(1).max(80)).max(20),
  filters: z.object({
    platforms: z.array(platformSchema).min(1).max(2),
    maxFollowers: nullableCountSchema,
    minLikes: nullableCountSchema,
    minLikeFollowerRatio: nullableCountSchema,
    publishedWithinDays: z.number().int().positive().max(3_650).nullable(),
    perPlatformLimit: z.number().int().min(1).max(200),
  }).strict(),
}).strict().refine(
  (request) => request.query.trim().length > 0 || request.hashtags.length > 0,
  { message: "A query or hashtag is required" },
);
const cancelRequestSchema = z.string().uuid();
const resumeRequestSchema = z.string().uuid();
const latestRecoveryRequestSchema = z.undefined();
const listResultsQuerySchema = z.object({
  jobId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(1_000),
  offset: z.number().int().nonnegative(),
}).strict();

export function parseSearchRequest(value: unknown): SearchRequest {
  return searchRequestSchema.parse(value);
}

export function parseCancelRequest(value: unknown): string {
  return cancelRequestSchema.parse(value);
}

export function parseResumeRequest(value: unknown): string {
  return resumeRequestSchema.parse(value);
}

export function parseLatestRecoveryRequest(value: unknown): undefined {
  return latestRecoveryRequestSchema.parse(value);
}

export function parseListResultsQuery(value: unknown): { jobId?: string; limit: number; offset: number } {
  return listResultsQuerySchema.parse(value);
}

interface RegisterSearchIpcOptions {
  ipcMain: Pick<IpcMain, "handle">;
  searchService: SearchService;
  repository: Pick<
    VideoRepository,
    "createSearchJob" | "updateSearchJobProgress" | "completeSearchJob" |
    "recordSearchJobResult" | "listSearchJobResults" | "findLatestSearchJobId" |
    "loadSearchJobForResume" | "findLatestPausedSearchJob" | "markSearchJobRunning"
  >;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
}

export function registerSearchIpc({ ipcMain, searchService, repository, isTrustedSender }: RegisterSearchIpcOptions): void {
  let activeSearch: { jobId: string; controller: AbortController } | null = null;
  const assertTrustedSender = (event: IpcMainInvokeEvent) => {
    if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender");
  };

  const runSearch = (
    event: IpcMainInvokeEvent,
    jobId: string,
    request: SearchRequest,
    controller: AbortController,
    initialProgress: SearchProgress,
    resume?: SearchResumeContext,
  ) => {
    let latestProgress = initialProgress;
    void searchService.run(
      request,
      controller.signal,
      (progress) => {
        latestProgress = progress;
        repository.updateSearchJobProgress(jobId, progress);
        event.sender.send(SEARCH_CHANNELS.progress, {
          jobId,
          progress,
          outcome: null,
        });
      },
      (record, matched, videoId, metadata) => repository.recordSearchJobResult(
        jobId,
        videoId,
        matched,
        record,
        metadata,
      ),
      resume,
    ).then((summary) => {
      repository.updateSearchJobProgress(jobId, summary);
      repository.completeSearchJob(jobId, summary.outcome, summary.recovery);
      const phase: SearchProgress["phase"] = summary.outcome.status === "completed"
        ? "complete"
        : summary.outcome.status;
      event.sender.send(SEARCH_CHANNELS.progress, {
        jobId,
        progress: {
          ...latestProgress,
          phase,
          scanned: summary.scanned,
          matched: summary.matched,
          ...(summary.outcome.reason === null ? {} : { reason: summary.outcome.reason }),
        },
        outcome: summary.outcome,
      });
    }).catch(() => {
      const outcome: SearchTerminalOutcome = {
        status: "failed",
        reason: {
          code: "platform-error",
          platform: latestProgress.platform,
          diagnostic: `${latestProgress.platform}-platform-error`,
          pageUrl: null,
        },
      };
      repository.completeSearchJob(jobId, outcome);
      event.sender.send(SEARCH_CHANNELS.progress, {
        jobId,
        progress: { ...latestProgress, phase: "failed", reason: outcome.reason },
        outcome,
      });
    }).finally(() => {
      if (activeSearch?.jobId === jobId) activeSearch = null;
    });
  };

  ipcMain.handle(SEARCH_CHANNELS.start, (event, rawRequest: unknown) => {
    assertTrustedSender(event);
    const request = parseSearchRequest(rawRequest);
    if (activeSearch !== null) {
      return { status: "busy" as const, activeJobId: activeSearch.jobId };
    }
    const job = repository.createSearchJob(request);
    const controller = new AbortController();
    activeSearch = { jobId: job.id, controller };
    const initialProgress: SearchProgress = {
      platform: request.filters.platforms[0],
      phase: "checking-login",
      scanned: 0,
      matched: 0,
    };

    runSearch(event, job.id, request, controller, initialProgress);

    return { status: "started" as const, jobId: job.id };
  });

  ipcMain.handle(SEARCH_CHANNELS.resume, (event, rawJobId: unknown) => {
    assertTrustedSender(event);
    const jobId = parseResumeRequest(rawJobId);
    if (activeSearch !== null) {
      return { status: "busy" as const, activeJobId: activeSearch.jobId };
    }
    const stored = repository.loadSearchJobForResume(jobId);
    if (stored === null || !repository.markSearchJobRunning(jobId)) {
      return { status: "not-resumable" as const };
    }
    const controller = new AbortController();
    activeSearch = { jobId, controller };
    runSearch(
      event,
      jobId,
      stored.request,
      controller,
      {
        platform: stored.recovery.platform,
        phase: "checking-login",
        scanned: stored.results.length,
        matched: stored.results.filter((result) => result.matched).length,
      },
      {
        startedAt: new Date(stored.createdAt),
        completedPlatforms: stored.recovery.completedPlatforms,
        existingResults: stored.results,
      },
    );
    return { status: "resumed" as const, jobId };
  });

  ipcMain.handle(SEARCH_CHANNELS.latestRecovery, (event, rawRequest: unknown) => {
    assertTrustedSender(event);
    parseLatestRecoveryRequest(rawRequest);
    const stored = repository.findLatestPausedSearchJob();
    if (stored === null) return null;
    return {
      jobId: stored.id,
      platform: stored.recovery.platform,
      reason: stored.recovery.stopReason,
      scanned: stored.scanned,
      matched: stored.matched,
      preservedCount: stored.matched,
      pageUrl: stored.recovery.pageUrl,
      diagnostic: stored.recovery.diagnostic,
      resumable: stored.recovery.resumable,
    };
  });

  ipcMain.handle(SEARCH_CHANNELS.cancel, (event, rawJobId: unknown) => {
    assertTrustedSender(event);
    const jobId = parseCancelRequest(rawJobId);
    if (activeSearch?.jobId !== jobId) return { cancelled: false };
    activeSearch.controller.abort();
    return { cancelled: true };
  });

  ipcMain.handle(SEARCH_CHANNELS.listResults, (event, rawQuery: unknown) => {
    assertTrustedSender(event);
    const query = parseListResultsQuery(rawQuery);
    const jobId = query.jobId ?? repository.findLatestSearchJobId();
    if (jobId === null) return { items: [], total: 0 };
    return repository.listSearchJobResults({ jobId, limit: query.limit, offset: query.offset });
  });
}
