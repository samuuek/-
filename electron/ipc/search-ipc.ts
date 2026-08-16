import type { IpcMain } from "electron";
import { z } from "zod";
import type { VideoRepository } from "../db/video-repository";
import type { SearchProgress, SearchRequest } from "../../src/connectors/platform-connector";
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
}

export function registerSearchIpc({ ipcMain, searchService, repository }: RegisterSearchIpcOptions): void {
  const controllers = new Map<string, AbortController>();

  ipcMain.handle(SEARCH_CHANNELS.start, (event, rawRequest: unknown) => {
    const request = parseSearchRequest(rawRequest);
    const job = repository.createSearchJob(request);
    const controller = new AbortController();
    controllers.set(job.id, controller);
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
          done: false,
          cancelled: false,
        });
      },
      (_record, matched, videoId) => repository.recordSearchJobResult(job.id, videoId, matched),
    ).then((summary) => {
      repository.updateSearchJobProgress(job.id, summary);
      repository.completeSearchJob(job.id, summary.cancelled ? "cancelled" : "completed");
      event.sender.send(SEARCH_CHANNELS.progress, {
        jobId: job.id,
        progress: { ...latestProgress, scanned: summary.scanned, matched: summary.matched },
        done: true,
        cancelled: summary.cancelled,
      });
    }).catch(() => {
      repository.completeSearchJob(job.id, "failed");
      event.sender.send(SEARCH_CHANNELS.progress, {
        jobId: job.id,
        progress: latestProgress,
        done: true,
        cancelled: false,
      });
    }).finally(() => {
      controllers.delete(job.id);
    });

    return { jobId: job.id };
  });

  ipcMain.handle(SEARCH_CHANNELS.cancel, (_event, rawJobId: unknown) => {
    const jobId = parseCancelRequest(rawJobId);
    const controller = controllers.get(jobId);
    controller?.abort();
    return { cancelled: controller !== undefined };
  });

  ipcMain.handle(SEARCH_CHANNELS.listResults, (_event, rawQuery: unknown) => {
    const query = parseListResultsQuery(rawQuery);
    const jobId = query.jobId ?? repository.findLatestSearchJobId();
    if (jobId === null) return { items: [], total: 0 };
    return repository.listSearchJobResults({ jobId, limit: query.limit, offset: query.offset });
  });
}
