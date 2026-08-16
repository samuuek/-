import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./database";
import { VideoRepository } from "./video-repository";
import { qualifyingVideo } from "../../tests/fixtures/videos";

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
});
