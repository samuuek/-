import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { VideoRepository } from "../db/video-repository";
import type {
  SearchProgress,
  SearchRequest,
  SearchTerminalOutcome,
} from "../../src/connectors/platform-connector";
import type { SearchService } from "../../src/services/search-service";

export const SEARCH_CHANNELS = {
  start: "radar:search:start",
  cancel: "radar:search:cancel",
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

export function parseListResultsQuery(value: unknown): { jobId?: string; limit: number; offset: number } {
  return listResultsQuerySchema.parse(value);
}

interface RegisterSearchIpcOptions {
  ipcMain: Pick<IpcMain, "handle">;
  searchService: SearchService;
  repository: Pick<
    VideoRepository,
    "createSearchJob" | "updateSearchJobProgress" | "completeSearchJob" |
    "recordSearchJobResult" | "listSearchJobResults" | "findLatestSearchJobId"
  >;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
}

export function registerSearchIpc({ ipcMain, searchService, repository, isTrustedSender }: RegisterSearchIpcOptions): void {
  let activeSearch: { jobId: string; controller: AbortController } | null = null;
  const assertTrustedSender = (event: IpcMainInvokeEvent) => {
    if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender");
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
    let latestProgress: SearchProgress = {
      platform: request.filters.platforms[0],
      phase: "checking-login",
      scanned: 0,
      matched: 0,
    };

    void searchService.run(
      request,
      controller.signal,
      (progress) => {
        latestProgress = progress;
        repository.updateSearchJobProgress(job.id, progress);
        event.sender.send(SEARCH_CHANNELS.progress, {
          jobId: job.id,
          progress,
          outcome: null,
        });
      },
      (record, matched, videoId, metadata) => repository.recordSearchJobResult(
        job.id,
        videoId,
        matched,
        record,
        metadata,
      ),
    ).then((summary) => {
      repository.updateSearchJobProgress(job.id, summary);
      repository.completeSearchJob(job.id, summary.outcome);
      const phase: SearchProgress["phase"] = summary.outcome.status === "completed"
        ? "complete"
        : summary.outcome.status;
      event.sender.send(SEARCH_CHANNELS.progress, {
        jobId: job.id,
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
        reason: { code: "platform-error", platform: latestProgress.platform },
      };
      repository.completeSearchJob(job.id, outcome);
      event.sender.send(SEARCH_CHANNELS.progress, {
        jobId: job.id,
        progress: { ...latestProgress, phase: "failed", reason: outcome.reason },
        outcome,
      });
    }).finally(() => {
      if (activeSearch?.jobId === job.id) activeSearch = null;
    });

    return { status: "started" as const, jobId: job.id };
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
