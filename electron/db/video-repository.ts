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

  completeSearchJob(id: string, outcome: SearchTerminalOutcome): void {
    this.database.prepare(`
      UPDATE search_jobs
      SET status = ?, terminal_reason = ?, completed_at = ?
      WHERE id = ?
    `).run(
      outcome.status,
      outcome.reason === null ? null : JSON.stringify(outcome.reason),
      new Date().toISOString(),
      id,
    );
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
