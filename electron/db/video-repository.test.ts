import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./database";
import { VideoRepository } from "./video-repository";
import { qualifyingVideo } from "../../tests/fixtures/videos";
import { videoAnalysisSchema } from "../../src/domain/analysis";

function createRepository() {
  const dir = mkdtempSync(join(tmpdir(), "radar-db-"));
  const db = openDatabase(join(dir, "radar.sqlite"));

  return { db, dir, repository: new VideoRepository(db) };
}

describe("VideoRepository", () => {
  const databases: Array<ReturnType<typeof createRepository>> = [];

  afterEach(() => {
    for (const { db, dir } of databases.splice(0)) {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("updates metrics without duplicating a video", () => {
    const database = createRepository();
    databases.push(database);
    const { repository } = database;

    repository.upsertVideo(qualifyingVideo);
    repository.upsertVideo({ ...qualifyingVideo, likes: 130_000, capturedAt: "2026-08-16T12:00:00Z" });

    expect(repository.listVideos({ limit: 20, offset: 0 })).toHaveLength(1);
    expect(repository.listVideos({ limit: 20, offset: 0 })[0]?.likes).toBe(130_000);
  });

  it("resolves both platform ID and canonical URL identities without crossing platforms", () => {
    const database = createRepository();
    databases.push(database);
    database.repository.upsertVideo(qualifyingVideo);

    expect(database.repository.findVideoByStableKey("douyin:video-001")).toMatchObject({ platformVideoId: "video-001" });
    expect(database.repository.findVideoByStableKey("xiaohongshu:video-001")).toBeNull();
    expect(database.repository.findVideoByStableKey("douyin:https://www.douyin.com/video/video-001")).toMatchObject({ platformVideoId: "video-001" });
    expect(database.repository.findVideoByStableKey("xiaohongshu:https://www.douyin.com/video/video-001")).toBeNull();
    expect(database.repository.findVideoByStableKey("not-a-key")).toBeNull();
  });

  it("keeps analysis history attached to the same video when URL fallback identity upgrades to platform ID", () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-analysis-identity-upgrade-"));
    const filePath = join(directory, "radar.sqlite");
    const database = openDatabase(filePath);
    const repository = new VideoRepository(database);
    const oldKey = `douyin:${qualifyingVideo.canonicalUrl}`;
    const newKey = "douyin:video-001";
    const analysis = videoAnalysisSchema.parse({
      completeness: "full", sourceText: { mode: "caption", text: "原字幕" }, summary: "URL 阶段", audience: [],
      contentType: "教程", hook: null, structure: [], emotions: [], painPoints: [], benefits: [], callToAction: null,
      script: "原字幕", viralFactors: [], reusableFormula: "结构", warnings: [],
    });
    repository.upsertVideo({ ...qualifyingVideo, platformVideoId: null });
    repository.saveAnalysis({
      id: "00000000-0000-4000-8000-000000000201", videoKey: oldKey, schemaVersion: 1,
      completeness: "full", sourceMode: "caption", analysis, modelIdentifier: "qwen2.5:3b",
      createdAt: "2026-08-17T08:00:00.000Z", updatedAt: "2026-08-17T08:00:00.000Z",
    });
    repository.upsertVideo(qualifyingVideo);
    repository.saveAnalysis({
      id: "00000000-0000-4000-8000-000000000202", videoKey: newKey, schemaVersion: 1,
      completeness: "full", sourceMode: "caption", analysis: { ...analysis, summary: "ID 阶段" }, modelIdentifier: "qwen2.5:3b",
      createdAt: "2026-08-17T09:00:00.000Z", updatedAt: "2026-08-17T09:00:00.000Z",
    });
    database.close();

    const reopened = openDatabase(filePath);
    const restored = new VideoRepository(reopened);
    expect(restored.listAnalysisHistory(oldKey).map(({ id }) => id)).toEqual([
      "00000000-0000-4000-8000-000000000202", "00000000-0000-4000-8000-000000000201",
    ]);
    expect(restored.listAnalysisHistory(newKey).map(({ id }) => id)).toEqual([
      "00000000-0000-4000-8000-000000000202", "00000000-0000-4000-8000-000000000201",
    ]);
    expect(restored.findLatestAnalysis(oldKey)?.id).toBe("00000000-0000-4000-8000-000000000202");
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("uses monotonic database insertion order when analysis timestamps are identical", () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-analysis-tie-"));
    const filePath = join(directory, "radar.sqlite");
    const database = openDatabase(filePath);
    const repository = new VideoRepository(database);
    repository.upsertVideo(qualifyingVideo);
    const analysis = videoAnalysisSchema.parse({
      completeness: "basic", sourceText: { mode: "metadata-only", text: null }, summary: "first", audience: [],
      contentType: "未知", hook: null, structure: [], emotions: [], painPoints: [], benefits: [], callToAction: null,
      script: null, viralFactors: [], reusableFormula: "待补充", warnings: ["full-transcript-unavailable"],
    });
    const timestamp = "2026-08-17T08:00:00.000Z";
    repository.saveAnalysis({
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff", videoKey: "douyin:video-001", schemaVersion: 1,
      completeness: "basic", sourceMode: "metadata-only", analysis, modelIdentifier: "qwen2.5:3b",
      createdAt: timestamp, updatedAt: timestamp,
    });
    repository.saveAnalysis({
      id: "00000000-0000-4000-8000-000000000001", videoKey: "douyin:video-001", schemaVersion: 1,
      completeness: "basic", sourceMode: "metadata-only", analysis: { ...analysis, summary: "second" }, modelIdentifier: "qwen2.5:3b",
      createdAt: timestamp, updatedAt: timestamp,
    });
    database.close();

    const reopened = openDatabase(filePath);
    expect(new VideoRepository(reopened).findLatestAnalysis("douyin:video-001")?.id)
      .toBe("00000000-0000-4000-8000-000000000001");
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("persists validated analysis history with stable IDs and returns latest across restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-analysis-history-"));
    const filePath = join(directory, "radar.sqlite");
    const database = openDatabase(filePath);
    const repository = new VideoRepository(database);
    repository.upsertVideo(qualifyingVideo);
    const analysis = videoAnalysisSchema.parse({
      completeness: "full",
      sourceText: { mode: "caption", text: "原字幕" },
      summary: "摘要",
      audience: ["职场新人"],
      contentType: "教程",
      hook: "开头",
      structure: [{ section: "开头", purpose: "吸引注意", evidence: "原字幕" }],
      emotions: ["期待"], painPoints: ["不会汇报"], benefits: ["三步模板"], callToAction: "收藏",
      script: "原字幕", viralFactors: ["痛点"], reusableFormula: "痛点 + 步骤", warnings: [],
    });
    repository.saveAnalysis({
      id: "00000000-0000-4000-8000-000000000101",
      videoKey: "douyin:video-001", schemaVersion: 1, completeness: "full", sourceMode: "caption",
      analysis, modelIdentifier: "qwen2.5:3b", createdAt: "2026-08-17T08:00:00.000Z", updatedAt: "2026-08-17T08:00:00.000Z",
    });
    repository.saveAnalysis({
      id: "00000000-0000-4000-8000-000000000102",
      videoKey: "douyin:video-001", schemaVersion: 1, completeness: "full", sourceMode: "caption",
      analysis: { ...analysis, summary: "更新摘要" }, modelIdentifier: "qwen2.5:7b",
      createdAt: "2026-08-17T09:00:00.000Z", updatedAt: "2026-08-17T09:00:00.000Z",
    });
    database.close();

    const reopened = openDatabase(filePath);
    const history = new VideoRepository(reopened).listAnalysisHistory("douyin:video-001");
    expect(history.map(({ id, analysis: value }) => ({ id, summary: value.summary }))).toEqual([
      { id: "00000000-0000-4000-8000-000000000102", summary: "更新摘要" },
      { id: "00000000-0000-4000-8000-000000000101", summary: "摘要" },
    ]);
    expect(new VideoRepository(reopened).findLatestAnalysis("douyin:video-001")?.id).toBe("00000000-0000-4000-8000-000000000102");
    expect(new VideoRepository(reopened).findAnalysisById("00000000-0000-4000-8000-000000000101")?.analysis.summary).toBe("摘要");
    expect(new VideoRepository(reopened).findAnalysisById("00000000-0000-4000-8000-000000000199")).toBeNull();
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("rejects wrong video keys, unvalidated JSON metadata, and sensitive persistence fields", () => {
    const database = createRepository();
    databases.push(database);
    database.repository.upsertVideo(qualifyingVideo);
    const input = {
      id: "00000000-0000-4000-8000-000000000103",
      videoKey: "xiaohongshu:video-001", schemaVersion: 1, completeness: "basic", sourceMode: "metadata-only",
      analysis: {
        completeness: "basic", sourceText: { mode: "metadata-only", text: null }, summary: "摘要", audience: [], contentType: "未知",
        hook: null, structure: [], emotions: [], painPoints: [], benefits: [], callToAction: null, script: null,
        viralFactors: [], reusableFormula: "待补充", warnings: ["full-transcript-unavailable"],
      },
      modelIdentifier: "qwen2.5:3b", createdAt: "2026-08-17T08:00:00.000Z", updatedAt: "2026-08-17T08:00:00.000Z",
    };

    expect(() => database.repository.saveAnalysis(input)).toThrow();
    expect(() => database.repository.saveAnalysis({ ...input, videoKey: "douyin:video-001", prompt: "SECRET" })).toThrow();
    expect(database.db.prepare("SELECT COUNT(*) AS count FROM analyses").get()).toEqual({ count: 0 });
  });

  it("uses the canonical URL as the duplicate key when a platform video ID is missing", () => {
    const database = createRepository();
    databases.push(database);
    const { repository } = database;
    const withoutId = { ...qualifyingVideo, platformVideoId: null };

    repository.upsertVideo(withoutId);
    repository.upsertVideo({ ...withoutId, title: "Updated title", capturedAt: "2026-08-16T12:00:00Z" });

    expect(repository.listVideos({ limit: 20, offset: 0 })).toMatchObject([{ title: "Updated title" }]);
  });

  it("preserves a known platform video ID when a later capture lacks one", () => {
    const database = createRepository();
    databases.push(database);
    const { repository } = database;

    repository.upsertVideo(qualifyingVideo);
    repository.upsertVideo({ ...qualifyingVideo, platformVideoId: null, capturedAt: "2026-08-16T12:00:00Z" });

    expect(repository.listVideos({ limit: 20, offset: 0 })).toMatchObject([{ platformVideoId: "video-001" }]);
  });

  it("upgrades an ID-less video at the same platform URL when its stable ID arrives", () => {
    const database = createRepository();
    databases.push(database);
    const { repository } = database;

    repository.upsertVideo({ ...qualifyingVideo, platformVideoId: null });
    repository.upsertVideo({
      ...qualifyingVideo,
      platformVideoId: "discovered-stable-id",
      title: "Stable identity discovered",
      capturedAt: "2026-08-16T12:00:00Z",
    });

    expect(repository.listVideos({ limit: 20, offset: 0 })).toMatchObject([
      { platformVideoId: "discovered-stable-id", title: "Stable identity discovered" },
    ]);
  });

  it("keeps distinct stable video IDs even when their canonical URLs match", () => {
    const database = createRepository();
    databases.push(database);
    const { repository } = database;

    repository.upsertVideo(qualifyingVideo);
    repository.upsertVideo({ ...qualifyingVideo, platformVideoId: "video-002", capturedAt: "2026-08-16T12:00:00Z" });

    expect(repository.listVideos({ limit: 20, offset: 0 })).toMatchObject([
      { platformVideoId: "video-002" },
      { platformVideoId: "video-001" },
    ]);
  });

  it("returns a requested page of newest captured videos", () => {
    const database = createRepository();
    databases.push(database);
    const { repository } = database;

    repository.upsertVideo({ ...qualifyingVideo, platformVideoId: "video-001", capturedAt: "2026-08-16T01:00:00Z" });
    repository.upsertVideo({ ...qualifyingVideo, platformVideoId: "video-002", canonicalUrl: "https://www.douyin.com/video/video-002", capturedAt: "2026-08-16T02:00:00Z" });

    expect(repository.listVideos({ limit: 1, offset: 1 })).toMatchObject([{ platformVideoId: "video-001" }]);
  });

  it("records search job progress and completion", () => {
    const database = createRepository();
    databases.push(database);
    const { db, repository } = database;

    const job = repository.createSearchJob({
      query: "职场成长",
      hashtags: ["工作汇报"],
      filters: {
        platforms: ["douyin"],
        maxFollowers: 50_000,
        minLikes: 10_000,
        minLikeFollowerRatio: 0.3,
        publishedWithinDays: 90,
        perPlatformLimit: 100,
      },
    });
    repository.updateSearchJobProgress(job.id, { scanned: 12, matched: 4 });
    repository.completeSearchJob(job.id, { status: "completed", reason: null });

    expect(
      db.prepare("SELECT status, scanned_count, matched_count, completed_at FROM search_jobs WHERE id = ?").get(job.id),
    ).toMatchObject({ status: "completed", scanned_count: 12, matched_count: 4, completed_at: expect.any(String) });
  });

  it("returns the job-time metric snapshot and exact match metadata after restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-history-"));
    const filePath = join(directory, "radar.sqlite");
    const database = openDatabase(filePath);
    const repository = new VideoRepository(database);
    const job = repository.createSearchJob({
      query: "职场成长",
      hashtags: ["工作汇报"],
      filters: {
        platforms: ["douyin"],
        maxFollowers: 50_000,
        minLikes: 10_000,
        minLikeFollowerRatio: 0.3,
        publishedWithinDays: 90,
        perPlatformLimit: 50,
      },
    });
    const videoId = repository.upsertVideo(qualifyingVideo);
    repository.recordSearchJobResult(job.id, videoId, true, qualifyingVideo, {
      matchType: "direct-topic",
      matchedTerms: ["职场成长", "#工作汇报"],
    });
    repository.completeSearchJob(job.id, { status: "completed", reason: null });
    repository.upsertVideo({
      ...qualifyingVideo,
      likes: 99_000,
      followers: 49_000,
      capturedAt: "2026-08-17T00:00:00Z",
    });
    database.close();

    const reopened = openDatabase(filePath);
    const page = new VideoRepository(reopened).listSearchJobResults({ jobId: job.id, limit: 10, offset: 0 });

    expect(page).toMatchObject({
      total: 1,
      items: [{
        likes: qualifyingVideo.likes,
        followers: qualifyingVideo.followers,
        capturedAt: qualifyingVideo.capturedAt,
        matchType: "direct-topic",
        matchedTerms: ["职场成长", "#工作汇报"],
      }],
    });
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("round-trips a paused job recovery checkpoint and its result history after restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "radar-recovery-"));
    const filePath = join(directory, "radar.sqlite");
    const database = openDatabase(filePath);
    const repository = new VideoRepository(database);
    const input = {
      query: "职场成长",
      hashtags: ["工作汇报"],
      filters: {
        platforms: ["douyin", "xiaohongshu"] as ("douyin" | "xiaohongshu")[],
        maxFollowers: 50_000,
        minLikes: 10_000,
        minLikeFollowerRatio: 0.3,
        publishedWithinDays: 90,
        perPlatformLimit: 3,
      },
    };
    const job = repository.createSearchJob(input);
    const matchedId = repository.upsertVideo(qualifyingVideo);
    const unmatched = {
      ...qualifyingVideo,
      platformVideoId: "video-002",
      canonicalUrl: "https://www.douyin.com/video/video-002",
      title: "相关结果",
      followers: 90_000,
    };
    const unmatchedId = repository.upsertVideo(unmatched);
    repository.recordSearchJobResult(job.id, matchedId, true, qualifyingVideo, {
      matchType: "direct-topic",
      matchedTerms: ["职场成长"],
    });
    repository.recordSearchJobResult(job.id, unmatchedId, false, unmatched, {
      matchType: "related",
      matchedTerms: [],
    });
    repository.updateSearchJobProgress(job.id, { scanned: 2, matched: 1 });
    repository.completeSearchJob(
      job.id,
      {
        status: "paused",
        reason: {
          code: "verification-required",
          platform: "douyin",
          diagnostic: "douyin-verification-required",
          pageUrl: "https://www.douyin.com/search",
        },
      },
      {
        platform: "douyin",
        resumeCursor: { platform: "douyin", uniqueScanned: 2, uniqueMatched: 1 },
        completedPlatforms: [],
        platformStates: { douyin: "paused", xiaohongshu: "pending" },
        stopReason: "verification-required",
        pageUrl: "https://www.douyin.com/search",
        diagnostic: "douyin-verification-required",
        resumable: true,
      },
    );
    database.close();

    const reopened = openDatabase(filePath);
    const restored = new VideoRepository(reopened).loadSearchJobForResume(job.id);

    expect(restored).toEqual({
      id: job.id,
      request: input,
      scanned: 2,
      matched: 1,
      createdAt: job.createdAt,
      recovery: {
        platform: "douyin",
        resumeCursor: { platform: "douyin", uniqueScanned: 2, uniqueMatched: 1 },
        completedPlatforms: [],
        platformStates: { douyin: "paused", xiaohongshu: "pending" },
        stopReason: "verification-required",
        pageUrl: "https://www.douyin.com/search",
        diagnostic: "douyin-verification-required",
        resumable: true,
      },
      results: [
        { videoId: matchedId, platform: "douyin", matched: true, stableKey: "id:video-001" },
        { videoId: unmatchedId, platform: "douyin", matched: false, stableKey: "id:video-002" },
      ],
    });
    expect(new VideoRepository(reopened).findLatestPausedSearchJob()?.id).toBe(job.id);
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("rejects extra recovery fields before sensitive values can be persisted", () => {
    const database = createRepository();
    databases.push(database);
    const job = database.repository.createSearchJob({
      query: "职场成长",
      hashtags: [],
      filters: {
        platforms: ["douyin"],
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 3,
      },
    });
    const safeCheckpoint = {
      platform: "douyin",
      resumeCursor: { platform: "douyin", uniqueScanned: 0, uniqueMatched: 0 },
      completedPlatforms: [],
      platformStates: { douyin: "paused", xiaohongshu: "skipped" },
      stopReason: "login-expired",
      pageUrl: null,
      diagnostic: "douyin-login-expired",
      resumable: true,
    };

    expect(() => database.repository.saveSearchJobRecovery(job.id, {
      ...safeCheckpoint,
      cookie: "session-secret",
    })).toThrow();
    expect(database.db.prepare("SELECT COUNT(*) AS count FROM search_job_recovery").get()).toEqual({ count: 0 });
  });

  it.each([
    "https://www.douyin.com/search/%E8%81%8C%E5%9C%BA%E6%88%90%E9%95%BF",
    "https://www.douyin.com/search?keyword=secret",
    "https://www.douyin.com/search#secret",
    "https://evil.example/search",
  ])("rejects an unsanitized recovery page URL: %s", (pageUrl) => {
    const database = createRepository();
    databases.push(database);
    const job = database.repository.createSearchJob({
      query: "职场成长",
      hashtags: [],
      filters: {
        platforms: ["douyin"],
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 3,
      },
    });

    expect(() => database.repository.saveSearchJobRecovery(job.id, {
      platform: "douyin",
      resumeCursor: { platform: "douyin", uniqueScanned: 0, uniqueMatched: 0 },
      completedPlatforms: [],
      platformStates: { douyin: "paused", xiaohongshu: "skipped" },
      stopReason: "verification-required",
      pageUrl,
      diagnostic: "douyin-verification-required",
      resumable: true,
    })).toThrow();
  });

  it("allows one legal running-to-terminal transition and keeps completed jobs immutable", () => {
    const database = createRepository();
    databases.push(database);
    const job = database.repository.createSearchJob({
      query: "职场成长",
      hashtags: [],
      filters: {
        platforms: ["douyin"],
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 3,
      },
    });

    expect(database.repository.completeSearchJob(job.id, { status: "completed", reason: null })).toBe(true);
    expect(database.repository.completeSearchJob(job.id, {
      status: "failed",
      reason: { code: "platform-error", platform: "douyin" },
    })).toBe(false);

    expect(database.db.prepare("SELECT status, terminal_reason FROM search_jobs WHERE id = ?").get(job.id))
      .toEqual({ status: "completed", terminal_reason: null });
  });

  it("does not overwrite or clear an existing paused checkpoint with a later failure", () => {
    const database = createRepository();
    databases.push(database);
    const job = database.repository.createSearchJob({
      query: "职场成长",
      hashtags: [],
      filters: {
        platforms: ["douyin"],
        maxFollowers: null,
        minLikes: null,
        minLikeFollowerRatio: null,
        publishedWithinDays: null,
        perPlatformLimit: 3,
      },
    });
    const checkpoint = {
      platform: "douyin" as const,
      resumeCursor: { platform: "douyin" as const, uniqueScanned: 1, uniqueMatched: 1 },
      completedPlatforms: [],
      platformStates: { douyin: "paused" as const, xiaohongshu: "skipped" as const },
      stopReason: "verification-required" as const,
      pageUrl: "https://www.douyin.com/search",
      diagnostic: "douyin-verification-required" as const,
      resumable: true,
    };
    database.repository.completeSearchJob(job.id, {
      status: "paused",
      reason: { code: "verification-required", platform: "douyin" },
    }, checkpoint);

    expect(database.repository.completeSearchJob(job.id, {
      status: "failed",
      reason: { code: "platform-error", platform: "douyin" },
    })).toBe(false);

    expect(database.repository.loadSearchJobForResume(job.id)?.recovery).toEqual(checkpoint);
  });
});
