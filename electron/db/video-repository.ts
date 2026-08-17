import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type {
  Platform,
  SearchFilters,
  SearchMatchMetadata,
  SearchResultRecord,
  VideoRecord,
} from "../../src/domain/video";
import type { SearchTerminalOutcome } from "../../src/connectors/platform-connector";
import {
  SEARCH_DIAGNOSTIC_CODES,
  type SearchRecoveryCheckpoint,
  type SearchRequest,
} from "../../src/connectors/platform-connector";
import { z } from "zod";
import {
  ANALYSIS_SCHEMA_VERSION,
  videoAnalysisSchema,
  type AnalysisCompleteness,
  type AnalysisSourceMode,
  type VideoAnalysis,
} from "../../src/domain/analysis";

export interface ListVideosQuery {
  limit: number;
  offset: number;
  platform?: Platform;
}

export interface ListSearchJobResultsQuery extends ListVideosQuery {
  jobId: string;
}

export interface VideoResultPage {
  items: SearchResultRecord[];
  total: number;
}

export interface CreateSearchJobInput {
  query: string;
  hashtags: string[];
  filters: SearchFilters;
}

export interface SearchJob {
  id: string;
  status: SearchJobStatus;
  createdAt: string;
}

export interface SearchJobProgress {
  scanned: number;
  matched: number;
}

export type SearchJobStatus = "running" | "completed" | "paused" | "cancelled" | "failed";
export type CompletedSearchJobStatus = Exclude<SearchJobStatus, "running">;

export interface SearchJobResultState {
  videoId: number;
  platform: Platform;
  matched: boolean;
  stableKey: string;
}

export interface ResumableSearchJob {
  id: string;
  request: SearchRequest;
  scanned: number;
  matched: number;
  createdAt: string;
  recovery: SearchRecoveryCheckpoint;
  results: SearchJobResultState[];
}

export interface SaveVideoAnalysisInput {
  id: string;
  videoKey: string;
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  completeness: AnalysisCompleteness;
  sourceMode: AnalysisSourceMode;
  analysis: VideoAnalysis;
  modelIdentifier: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredVideoAnalysis extends SaveVideoAnalysisInput {}

const platformSchema = z.enum(["douyin", "xiaohongshu"]);
const platformStateSchema = z.enum(["pending", "running", "paused", "completed", "failed", "skipped"]);
const resumeCursorSchema = z.object({
  platform: platformSchema,
  uniqueScanned: z.number().int().nonnegative(),
  uniqueMatched: z.number().int().nonnegative(),
}).strict();
const recoveryCheckpointSchema = z.object({
  platform: platformSchema,
  resumeCursor: resumeCursorSchema,
  completedPlatforms: z.array(platformSchema).max(2),
  platformStates: z.object({
    douyin: platformStateSchema,
    xiaohongshu: platformStateSchema,
  }).strict(),
  stopReason: z.enum(["login-expired", "verification-required", "unsupported-page", "platform-error"]),
  pageUrl: z.string().url().max(2_048).nullable(),
  diagnostic: z.enum(SEARCH_DIAGNOSTIC_CODES),
  resumable: z.boolean(),
}).strict().superRefine((checkpoint, context) => {
  if (checkpoint.resumeCursor.platform !== checkpoint.platform) {
    context.addIssue({ code: "custom", message: "Resume cursor platform must match the paused platform" });
  }
  if (checkpoint.resumeCursor.uniqueMatched > checkpoint.resumeCursor.uniqueScanned) {
    context.addIssue({ code: "custom", message: "Matched count cannot exceed scanned count" });
  }
  if (new Set(checkpoint.completedPlatforms).size !== checkpoint.completedPlatforms.length) {
    context.addIssue({ code: "custom", message: "Completed platforms must be unique" });
  }
  const expectedResumable = checkpoint.stopReason === "login-expired"
    || checkpoint.stopReason === "verification-required";
  if (checkpoint.resumable !== expectedResumable) {
    context.addIssue({ code: "custom", message: "Only login and verification pauses are resumable" });
  }
  if (!checkpoint.diagnostic.startsWith(`${checkpoint.platform}-`)) {
    context.addIssue({ code: "custom", message: "Diagnostic platform must match recovery platform" });
  }
  if (checkpoint.pageUrl !== null && !isSanitizedOfficialPageUrl(checkpoint.platform, checkpoint.pageUrl)) {
    context.addIssue({ code: "custom", message: "Recovery URL must be sanitized and official" });
  }
});

const storedFiltersSchema = z.object({
  platforms: z.array(platformSchema).min(1).max(2),
  maxFollowers: z.number().finite().nonnegative().nullable(),
  minLikes: z.number().finite().nonnegative().nullable(),
  minLikeFollowerRatio: z.number().finite().nonnegative().nullable(),
  publishedWithinDays: z.number().int().positive().max(3_650).nullable(),
  perPlatformLimit: z.number().int().min(1).max(200),
}).strict();

const saveVideoAnalysisSchema = z.object({
  id: z.string().uuid(),
  videoKey: z.string().min(1).max(2_200),
  schemaVersion: z.literal(ANALYSIS_SCHEMA_VERSION),
  completeness: z.enum(["full", "basic"]),
  sourceMode: z.enum(["caption", "asr", "metadata-only"]),
  analysis: videoAnalysisSchema,
  modelIdentifier: z.string().trim().min(1).max(200),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict().superRefine((input, context) => {
  if (input.completeness !== input.analysis.completeness) {
    context.addIssue({ code: "custom", path: ["completeness"], message: "Stored completeness must match validated analysis" });
  }
  if (input.sourceMode !== input.analysis.sourceText.mode) {
    context.addIssue({ code: "custom", path: ["sourceMode"], message: "Stored source mode must match validated analysis" });
  }
});

function isSanitizedOfficialPageUrl(platform: Platform, value: string): boolean {
  try {
    const parsed = new URL(value);
    const expectedHost = platform === "douyin" ? "www.douyin.com" : "www.xiaohongshu.com";
    if (parsed.protocol !== "https:" || parsed.hostname !== expectedHost || parsed.search !== "" || parsed.hash !== "") {
      return false;
    }
    if (platform === "douyin" && parsed.pathname.startsWith("/search/")) return false;
    return true;
  } catch {
    return false;
  }
}

interface VideoRow {
  platform: Platform;
  platform_video_id: string | null;
  canonical_url: string;
  author_platform_id: string | null;
  author_name: string;
  author_url: string;
  title: string;
  body: string | null;
  content_type: string | null;
  hashtags_json: string;
  published_at: string | null;
  followers: number | null;
  likes: number | null;
  comments: number | null;
  collections: number | null;
  shares: number | null;
  captured_at: string;
}

interface SearchResultRow extends VideoRow {
  match_type: SearchResultRecord["matchType"];
  matched_terms_json: string;
}

export class VideoRepository {
  constructor(private readonly database: Database.Database) {}

  upsertVideo(record: VideoRecord): number {
    return this.database.transaction(() => {
      const authorId = this.upsertAuthor(record);
      const videoId = this.upsertVideoDetails(record, authorId);
      const likeFollowerRatio = record.likes !== null && record.followers !== null && record.followers > 0
        ? record.likes / record.followers
        : null;

      this.database.prepare(`
        INSERT INTO video_metrics (
          video_id, likes, comments, collections, shares, followers, like_follower_ratio, captured_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(video_id, captured_at) DO UPDATE SET
          likes = excluded.likes,
          comments = excluded.comments,
          collections = excluded.collections,
          shares = excluded.shares,
          followers = excluded.followers,
          like_follower_ratio = excluded.like_follower_ratio
      `).run(
        videoId,
        record.likes,
        record.comments,
        record.collections,
        record.shares,
        record.followers,
        likeFollowerRatio,
        record.capturedAt,
      );
      return videoId;
    })();
  }

  findVideoByStableKey(videoKey: string): VideoRecord | null {
    const videoId = this.findVideoIdByStableKey(videoKey);
    if (videoId === null) return null;
    const row = this.database.prepare(`
      SELECT
        v.platform,
        v.platform_video_id,
        v.canonical_url,
        a.platform_author_id,
        a.name AS author_name,
        a.author_url,
        v.title,
        v.body,
        v.content_type,
        v.hashtags_json,
        v.published_at,
        m.followers,
        m.likes,
        m.comments,
        m.collections,
        m.shares,
        m.captured_at
      FROM videos AS v
      JOIN authors AS a ON a.id = v.author_id
      LEFT JOIN video_metrics AS m ON m.id = (
        SELECT latest.id FROM video_metrics AS latest
        WHERE latest.video_id = v.id
        ORDER BY latest.captured_at DESC, latest.id DESC LIMIT 1
      )
      WHERE v.id = ?
      LIMIT 1
    `).get(videoId) as VideoRow | undefined;
    return row === undefined ? null : this.mapVideoRow(row);
  }

  saveAnalysis(value: unknown): StoredVideoAnalysis {
    const input = saveVideoAnalysisSchema.parse(value) as SaveVideoAnalysisInput;
    const videoId = this.findVideoIdByStableKey(input.videoKey);
    if (videoId === null) throw new Error("Cannot save analysis for a missing or mismatched video key");

    this.database.prepare(`
      INSERT INTO analyses (
        id, video_id, mode, recognized_text, structured_breakdown_json, local_model, created_at,
        video_key, schema_version, completeness, source_mode, validated_json, model_identifier, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      videoId,
      input.sourceMode,
      input.analysis.sourceText.text,
      JSON.stringify(input.analysis),
      input.modelIdentifier,
      input.createdAt,
      input.videoKey,
      input.schemaVersion,
      input.completeness,
      input.sourceMode,
      JSON.stringify(input.analysis),
      input.modelIdentifier,
      input.updatedAt,
    );
    return input;
  }

  listAnalysisHistory(videoKey: string): StoredVideoAnalysis[] {
    const videoId = this.findVideoIdByStableKey(videoKey);
    if (videoId === null) return [];
    const rows = this.database.prepare(`
      SELECT id, video_key, schema_version, completeness, source_mode, validated_json,
             model_identifier, created_at, updated_at
      FROM analyses
      WHERE video_id = ? AND validated_json IS NOT NULL
      ORDER BY created_at DESC, analyses.rowid DESC
    `).all(videoId) as Array<{
      id: string;
      video_key: string;
      schema_version: number;
      completeness: AnalysisCompleteness;
      source_mode: AnalysisSourceMode;
      validated_json: string;
      model_identifier: string;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => saveVideoAnalysisSchema.parse({
      id: row.id,
      videoKey: row.video_key,
      schemaVersion: row.schema_version,
      completeness: row.completeness,
      sourceMode: row.source_mode,
      analysis: JSON.parse(row.validated_json),
      modelIdentifier: row.model_identifier,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })) as StoredVideoAnalysis[];
  }

  findLatestAnalysis(videoKey: string): StoredVideoAnalysis | null {
    return this.listAnalysisHistory(videoKey)[0] ?? null;
  }

  findAnalysisById(analysisId: string): StoredVideoAnalysis | null {
    const parsedId = z.string().uuid().parse(analysisId);
    const row = this.database.prepare(`
      SELECT id, video_key, schema_version, completeness, source_mode, validated_json,
             model_identifier, created_at, updated_at
      FROM analyses
      WHERE id = ? AND validated_json IS NOT NULL
      LIMIT 1
    `).get(parsedId) as {
      id: string; video_key: string; schema_version: number; completeness: AnalysisCompleteness;
      source_mode: AnalysisSourceMode; validated_json: string; model_identifier: string;
      created_at: string; updated_at: string;
    } | undefined;
    if (row === undefined) return null;
    return saveVideoAnalysisSchema.parse({
      id: row.id, videoKey: row.video_key, schemaVersion: row.schema_version,
      completeness: row.completeness, sourceMode: row.source_mode,
      analysis: JSON.parse(row.validated_json), modelIdentifier: row.model_identifier,
      createdAt: row.created_at, updatedAt: row.updated_at,
    }) as StoredVideoAnalysis;
  }

  recordSearchJobResult(
    jobId: string,
    videoId: number,
    matched: boolean,
    snapshot: VideoRecord,
    metadata: SearchMatchMetadata,
  ): void {
    this.database.prepare(`
      INSERT INTO search_job_results (
        job_id, video_id, matched, position,
        snapshot_followers, snapshot_likes, snapshot_comments, snapshot_collections,
        snapshot_shares, snapshot_captured_at, match_type, matched_terms_json
      )
      VALUES (
        ?,
        ?,
        ?,
        COALESCE((SELECT MAX(position) + 1 FROM search_job_results WHERE job_id = ?), 0),
        ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(job_id, video_id) DO UPDATE SET
        matched = MAX(search_job_results.matched, excluded.matched),
        snapshot_followers = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.snapshot_followers ELSE search_job_results.snapshot_followers END,
        snapshot_likes = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.snapshot_likes ELSE search_job_results.snapshot_likes END,
        snapshot_comments = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.snapshot_comments ELSE search_job_results.snapshot_comments END,
        snapshot_collections = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.snapshot_collections ELSE search_job_results.snapshot_collections END,
        snapshot_shares = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.snapshot_shares ELSE search_job_results.snapshot_shares END,
        snapshot_captured_at = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.snapshot_captured_at ELSE search_job_results.snapshot_captured_at END,
        match_type = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.match_type ELSE search_job_results.match_type END,
        matched_terms_json = CASE WHEN excluded.matched = 1 OR search_job_results.matched = 0 THEN excluded.matched_terms_json ELSE search_job_results.matched_terms_json END
    `).run(
      jobId,
      videoId,
      matched ? 1 : 0,
      jobId,
      snapshot.followers,
      snapshot.likes,
      snapshot.comments,
      snapshot.collections,
      snapshot.shares,
      snapshot.capturedAt,
      metadata.matchType,
      JSON.stringify(metadata.matchedTerms),
    );
  }

  listSearchJobResults(query: ListSearchJobResultsQuery): VideoResultPage {
    if (!Number.isInteger(query.limit) || query.limit < 1) {
      throw new Error("limit must be a positive integer");
    }
    if (!Number.isInteger(query.offset) || query.offset < 0) {
      throw new Error("offset must be a non-negative integer");
    }

    const total = (this.database.prepare(`
      SELECT COUNT(*) AS count
      FROM search_job_results
      WHERE job_id = ? AND matched = 1
    `).get(query.jobId) as { count: number }).count;
    const rows = this.database.prepare(`
      SELECT
        v.platform,
        v.platform_video_id,
        v.canonical_url,
        a.platform_author_id,
        a.name AS author_name,
        a.author_url,
        v.title,
        v.body,
        v.content_type,
        v.hashtags_json,
        v.published_at,
        CASE WHEN result.snapshot_captured_at IS NULL THEN m.followers ELSE result.snapshot_followers END AS followers,
        CASE WHEN result.snapshot_captured_at IS NULL THEN m.likes ELSE result.snapshot_likes END AS likes,
        CASE WHEN result.snapshot_captured_at IS NULL THEN m.comments ELSE result.snapshot_comments END AS comments,
        CASE WHEN result.snapshot_captured_at IS NULL THEN m.collections ELSE result.snapshot_collections END AS collections,
        CASE WHEN result.snapshot_captured_at IS NULL THEN m.shares ELSE result.snapshot_shares END AS shares,
        COALESCE(result.snapshot_captured_at, m.captured_at) AS captured_at,
        result.match_type,
        result.matched_terms_json
      FROM search_job_results AS result
      JOIN videos AS v ON v.id = result.video_id
      JOIN authors AS a ON a.id = v.author_id
      LEFT JOIN video_metrics AS m ON m.id = (
        SELECT latest.id
        FROM video_metrics AS latest
        WHERE latest.video_id = v.id
        ORDER BY latest.captured_at DESC, latest.id DESC
        LIMIT 1
      )
      WHERE result.job_id = ? AND result.matched = 1
      ORDER BY result.position ASC
      LIMIT ? OFFSET ?
    `).all(query.jobId, query.limit, query.offset) as SearchResultRow[];

    return {
      items: rows.map((row) => ({
        ...this.mapVideoRow(row),
        matchType: row.match_type,
        matchedTerms: JSON.parse(row.matched_terms_json) as string[],
      })),
      total,
    };
  }

  findLatestSearchJobId(): string | null {
    const row = this.database.prepare(`
      SELECT id
      FROM search_jobs
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get() as { id: string } | undefined;
    return row?.id ?? null;
  }

  findSearchJobRequest(jobId: string): CreateSearchJobInput | null {
    const id = z.string().uuid().parse(jobId);
    const row = this.database.prepare(`
      SELECT query, hashtags_json, filters_json
      FROM search_jobs
      WHERE id = ?
      LIMIT 1
    `).get(id) as { query: string; hashtags_json: string; filters_json: string } | undefined;
    if (row === undefined) return null;
    return {
      query: row.query,
      hashtags: z.array(z.string().trim().min(1).max(100)).max(50).parse(JSON.parse(row.hashtags_json)),
      filters: storedFiltersSchema.parse(JSON.parse(row.filters_json)),
    };
  }

  listVideos(query: ListVideosQuery): VideoRecord[] {
    if (!Number.isInteger(query.limit) || query.limit < 1) {
      throw new Error("limit must be a positive integer");
    }
    if (!Number.isInteger(query.offset) || query.offset < 0) {
      throw new Error("offset must be a non-negative integer");
    }

    const platformFilter = query.platform === undefined ? "" : "WHERE v.platform = ?";
    const parameters: Array<number | string> = query.platform === undefined
      ? [query.limit, query.offset]
      : [query.platform, query.limit, query.offset];
    const rows = this.database.prepare(`
      SELECT
        v.platform,
        v.platform_video_id,
        v.canonical_url,
        a.platform_author_id,
        a.name AS author_name,
        a.author_url,
        v.title,
        v.body,
        v.content_type,
        v.hashtags_json,
        v.published_at,
        m.followers,
        m.likes,
        m.comments,
        m.collections,
        m.shares,
        m.captured_at
      FROM videos AS v
      JOIN authors AS a ON a.id = v.author_id
      JOIN video_metrics AS m ON m.id = (
        SELECT latest.id
        FROM video_metrics AS latest
        WHERE latest.video_id = v.id
        ORDER BY latest.captured_at DESC, latest.id DESC
        LIMIT 1
      )
      ${platformFilter}
      ORDER BY m.captured_at DESC, v.id DESC
      LIMIT ? OFFSET ?
    `).all(...parameters) as VideoRow[];

    return rows.map((row) => this.mapVideoRow(row));
  }

  private mapVideoRow(row: VideoRow): VideoRecord {
    return {
      platform: row.platform,
      platformVideoId: row.platform_video_id,
      canonicalUrl: row.canonical_url,
      authorPlatformId: row.author_platform_id,
      authorName: row.author_name,
      authorUrl: row.author_url,
      title: row.title,
      body: row.body,
      contentType: row.content_type,
      hashtags: JSON.parse(row.hashtags_json) as string[],
      publishedAt: row.published_at,
      followers: row.followers,
      likes: row.likes,
      comments: row.comments,
      collections: row.collections,
      shares: row.shares,
      capturedAt: row.captured_at,
    };
  }

  private findVideoIdByStableKey(videoKey: string): number | null {
    const separator = videoKey.indexOf(":");
    if (separator < 1) return null;
    const platform = platformSchema.safeParse(videoKey.slice(0, separator));
    const identity = videoKey.slice(separator + 1);
    if (!platform.success || identity === "") return null;
    const byCanonicalUrl = identity.startsWith("https://");
    if (!byCanonicalUrl && identity.includes("://")) return null;
    if (!byCanonicalUrl) {
      const row = this.database.prepare(`
        SELECT id FROM videos WHERE platform = ? AND platform_video_id = ? LIMIT 1
      `).get(platform.data, identity) as { id: number } | undefined;
      return row?.id ?? null;
    }
    const rows = this.database.prepare(`
      SELECT id FROM videos WHERE platform = ? AND canonical_url = ? LIMIT 2
    `).all(platform.data, identity) as Array<{ id: number }>;
    return rows.length === 1 ? rows[0]!.id : null;
  }

  createSearchJob(input: CreateSearchJobInput): SearchJob {
    const job: SearchJob = {
      id: randomUUID(),
      status: "running",
      createdAt: new Date().toISOString(),
    };

    this.database.prepare(`
      INSERT INTO search_jobs (
        id, query, hashtags_json, filters_json, platforms_json, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      job.id,
      input.query,
      JSON.stringify(input.hashtags),
      JSON.stringify(input.filters),
      JSON.stringify(input.filters.platforms),
      job.status,
      job.createdAt,
    );

    return job;
  }

  updateSearchJobProgress(id: string, progress: SearchJobProgress): void {
    this.database.prepare(`
      UPDATE search_jobs
      SET scanned_count = ?, matched_count = ?
      WHERE id = ?
    `).run(progress.scanned, progress.matched, id);
  }

  completeSearchJob(id: string, outcome: SearchTerminalOutcome, recovery?: unknown): boolean {
    return this.database.transaction(() => {
      const transition = this.database.prepare(`
        UPDATE search_jobs
        SET status = ?, terminal_reason = ?, completed_at = ?
        WHERE id = ? AND status = 'running'
      `).run(
        outcome.status,
        outcome.reason === null ? null : JSON.stringify(outcome.reason),
        new Date().toISOString(),
        id,
      );
      if (transition.changes !== 1) return false;
      if (recovery === undefined || recovery === null) {
        this.database.prepare("DELETE FROM search_job_recovery WHERE job_id = ?").run(id);
      } else {
        this.saveSearchJobRecovery(id, recovery);
      }
      return true;
    })();
  }

  saveSearchJobRecovery(id: string, value: unknown): SearchRecoveryCheckpoint {
    const recovery = recoveryCheckpointSchema.parse(value) as SearchRecoveryCheckpoint;
    this.database.prepare(`
      INSERT INTO search_job_recovery (
        job_id, current_platform, resume_cursor_json, completed_platforms_json,
        platform_states_json, stop_reason, sanitized_page_url, selector_diagnostic,
        resumable, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        current_platform = excluded.current_platform,
        resume_cursor_json = excluded.resume_cursor_json,
        completed_platforms_json = excluded.completed_platforms_json,
        platform_states_json = excluded.platform_states_json,
        stop_reason = excluded.stop_reason,
        sanitized_page_url = excluded.sanitized_page_url,
        selector_diagnostic = excluded.selector_diagnostic,
        resumable = excluded.resumable,
        updated_at = excluded.updated_at
    `).run(
      id,
      recovery.platform,
      JSON.stringify(recovery.resumeCursor),
      JSON.stringify(recovery.completedPlatforms),
      JSON.stringify(recovery.platformStates),
      recovery.stopReason,
      recovery.pageUrl,
      recovery.diagnostic,
      recovery.resumable ? 1 : 0,
      new Date().toISOString(),
    );
    return recovery;
  }

  loadSearchJobForResume(id: string): ResumableSearchJob | null {
    const row = this.database.prepare(`
      SELECT
        job.id,
        job.query,
        job.hashtags_json,
        job.filters_json,
        job.scanned_count,
        job.matched_count,
        job.created_at,
        recovery.current_platform,
        recovery.resume_cursor_json,
        recovery.completed_platforms_json,
        recovery.platform_states_json,
        recovery.stop_reason,
        recovery.sanitized_page_url,
        recovery.selector_diagnostic,
        recovery.resumable
      FROM search_jobs AS job
      JOIN search_job_recovery AS recovery ON recovery.job_id = job.id
      WHERE job.id = ? AND job.status = 'paused' AND recovery.resumable = 1
    `).get(id) as {
      id: string;
      query: string;
      hashtags_json: string;
      filters_json: string;
      scanned_count: number;
      matched_count: number;
      created_at: string;
      current_platform: Platform;
      resume_cursor_json: string;
      completed_platforms_json: string;
      platform_states_json: string;
      stop_reason: SearchRecoveryCheckpoint["stopReason"];
      sanitized_page_url: string | null;
      selector_diagnostic: SearchRecoveryCheckpoint["diagnostic"];
      resumable: number;
    } | undefined;
    if (row === undefined) return null;

    const request = {
      query: row.query,
      hashtags: z.array(z.string().trim().min(1).max(80)).max(20).parse(JSON.parse(row.hashtags_json)),
      filters: storedFiltersSchema.parse(JSON.parse(row.filters_json)),
    };
    const recovery = recoveryCheckpointSchema.parse({
      platform: row.current_platform,
      resumeCursor: JSON.parse(row.resume_cursor_json),
      completedPlatforms: JSON.parse(row.completed_platforms_json),
      platformStates: JSON.parse(row.platform_states_json),
      stopReason: row.stop_reason,
      pageUrl: row.sanitized_page_url,
      diagnostic: row.selector_diagnostic,
      resumable: row.resumable === 1,
    }) as SearchRecoveryCheckpoint;
    const results = this.database.prepare(`
      SELECT result.video_id, video.platform, video.platform_video_id, video.canonical_url, result.matched
      FROM search_job_results AS result
      JOIN videos AS video ON video.id = result.video_id
      WHERE result.job_id = ?
      ORDER BY result.position ASC
    `).all(id) as Array<{
      video_id: number;
      platform: Platform;
      platform_video_id: string | null;
      canonical_url: string;
      matched: number;
    }>;

    return {
      id: row.id,
      request,
      scanned: row.scanned_count,
      matched: row.matched_count,
      createdAt: row.created_at,
      recovery,
      results: results.map((result) => ({
        videoId: result.video_id,
        platform: result.platform,
        matched: result.matched === 1,
        stableKey: result.platform_video_id === null
          ? `url:${result.canonical_url}`
          : `id:${result.platform_video_id}`,
      })),
    };
  }

  findLatestPausedSearchJob(): ResumableSearchJob | null {
    const row = this.database.prepare(`
      SELECT job.id
      FROM search_jobs AS job
      JOIN search_job_recovery AS recovery ON recovery.job_id = job.id
      WHERE job.status = 'paused' AND recovery.resumable = 1
      ORDER BY job.created_at DESC, job.rowid DESC
      LIMIT 1
    `).get() as { id: string } | undefined;
    return row === undefined ? null : this.loadSearchJobForResume(row.id);
  }

  markSearchJobRunning(id: string): boolean {
    const result = this.database.prepare(`
      UPDATE search_jobs
      SET status = 'running', terminal_reason = NULL, completed_at = NULL
      WHERE id = ?
        AND status = 'paused'
        AND EXISTS (
          SELECT 1
          FROM search_job_recovery
          WHERE job_id = search_jobs.id AND resumable = 1
        )
    `).run(id);
    return result.changes === 1;
  }

  private upsertAuthor(record: VideoRecord): number {
    const timestamp = record.capturedAt;
    this.database.prepare(`
      INSERT INTO authors (platform, platform_author_id, name, author_url, followers, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET
        platform_author_id = excluded.platform_author_id,
        name = excluded.name,
        author_url = excluded.author_url,
        followers = excluded.followers,
        updated_at = excluded.updated_at
    `).run(
      record.platform,
      record.authorPlatformId,
      record.authorName,
      record.authorUrl,
      record.followers,
      timestamp,
    );

    const author = this.database.prepare(`
      SELECT id
      FROM authors
      WHERE platform = ? AND author_url = ?
    `).get(record.platform, record.authorUrl) as { id: number };

    return author.id;
  }

  private upsertVideoDetails(record: VideoRecord, authorId: number): number {
    const existing = (record.platformVideoId === null
      ? this.database.prepare(`
          SELECT id
          FROM videos
          WHERE platform = ? AND canonical_url = ?
          ORDER BY CASE WHEN platform_video_id IS NULL THEN 0 ELSE 1 END
          LIMIT 1
        `).get(record.platform, record.canonicalUrl)
      : this.database.prepare(`
          SELECT id
          FROM videos
          WHERE platform = ? AND platform_video_id = ?
        `).get(record.platform, record.platformVideoId)
          ?? this.database.prepare(`
            SELECT id
            FROM videos
            WHERE platform = ? AND canonical_url = ? AND platform_video_id IS NULL
            LIMIT 1
          `).get(record.platform, record.canonicalUrl)
    ) as { id: number } | undefined;

    if (existing === undefined) {
      const inserted = this.database.prepare(`
        INSERT INTO videos (
          platform, platform_video_id, canonical_url, author_id, title, body, content_type,
          hashtags_json, published_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        record.platform,
        record.platformVideoId,
        record.canonicalUrl,
        authorId,
        record.title,
        record.body,
        record.contentType,
        JSON.stringify(record.hashtags),
        record.publishedAt,
        record.capturedAt,
        record.capturedAt,
      );

      return Number(inserted.lastInsertRowid);
    }

    this.database.prepare(`
      UPDATE videos
      SET platform_video_id = COALESCE(?, platform_video_id), canonical_url = ?, author_id = ?, title = ?, body = ?,
          content_type = ?, hashtags_json = ?, published_at = ?, updated_at = ?
      WHERE id = ?
    `).run(
      record.platformVideoId,
      record.canonicalUrl,
      authorId,
      record.title,
      record.body,
      record.contentType,
      JSON.stringify(record.hashtags),
      record.publishedAt,
      record.capturedAt,
      existing.id,
    );

    return existing.id;
  }
}
