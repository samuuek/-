import { describe, expect, it, vi } from "vitest";
import { videoStableKey } from "../../src/domain/video";
import { exportFixture } from "../../tests/fixtures/export-records";
import { createExportInputLoader } from "./export-data-source";

describe("createExportInputLoader", () => {
  it("uses the requested search job, filters selected keys exactly, and loads latest analyses", async () => {
    const records = exportFixture.results;
    const analyses = new Map(exportFixture.analyses.map((item) => [item.videoKey, item]));
    const videoRepository = {
      findLatestSearchJobId: vi.fn(() => "latest-job"),
      findSearchJobRequest: vi.fn(() => ({ query: "职场成长", hashtags: ["工作汇报"], filters: exportFixture.searchConditions })),
      listSearchJobResults: vi.fn(() => ({ items: records, total: records.length })),
      findLatestAnalysis: vi.fn((key: string) => analyses.get(key) ?? null),
    };
    const trendingRepository = { getMostRecent: vi.fn(() => ({ request: { scope: exportFixture.trendingContext.scope, window: exportFixture.trendingContext.window, startAt: null, endAt: null, limit: 5 as const }, topics: exportFixture.trendingTopics, videos: exportFixture.trendingVideos, capturedAt: exportFixture.trendingContext.capturedAt })) };
    const load = createExportInputLoader({ videoRepository, trendingRepository });
    const selectedKey = videoStableKey(records[1]!);

    const input = await load({ scope: "selected-only", searchJobId: "chosen-job", selectedVideoKeys: [selectedKey] }, "2026-08-17T09:00:00.000Z");

    expect(videoRepository.findSearchJobRequest).toHaveBeenCalledWith("chosen-job");
    expect(videoRepository.listSearchJobResults).toHaveBeenCalledWith({ jobId: "chosen-job", limit: 1_000, offset: 0 });
    expect(input.results).toEqual([records[1]]);
    expect(input.analyses.every((analysis) => analysis.videoKey === selectedKey)).toBe(true);
    expect(input.searchConditions).toEqual(exportFixture.searchConditions);
    expect(input.trendingTopics).toEqual(exportFixture.trendingTopics);
  });

  it("fails closed for a missing job or selected key and tolerates no trending snapshot", async () => {
    const record = exportFixture.results[0]!;
    const base = {
      findLatestSearchJobId: vi.fn(() => "latest-job"),
      findSearchJobRequest: vi.fn(() => null),
      listSearchJobResults: vi.fn(() => ({ items: [record], total: 1 })),
      findLatestAnalysis: vi.fn(() => null),
    };
    const loadMissingJob = createExportInputLoader({ videoRepository: base, trendingRepository: { getMostRecent: () => null } });
    await expect(loadMissingJob({ scope: "current-filter", selectedVideoKeys: [] }, "2026-08-17T09:00:00.000Z")).rejects.toThrow("export-job-not-found");

    const loadMissingKey = createExportInputLoader({ videoRepository: { ...base, findSearchJobRequest: vi.fn(() => ({ query: "q", hashtags: [], filters: exportFixture.searchConditions })) }, trendingRepository: { getMostRecent: () => null } });
    await expect(loadMissingKey({ scope: "selected-only", selectedVideoKeys: ["douyin:not-present"] }, "2026-08-17T09:00:00.000Z")).rejects.toThrow("export-selection-mismatch");
  });
});
