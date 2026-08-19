import { describe, expect, it } from "vitest";
import { qualifyingVideo } from "../../tests/fixtures/videos";
import type { VideoRecord } from "../domain/video";
import type { SearchRequest } from "./platform-connector";
import { MockConnector } from "./mock-connector";

const request: SearchRequest = {
  query: "恢复验证",
  hashtags: [],
  filters: {
    platforms: ["douyin"],
    maxFollowers: null,
    minLikes: null,
    minLikeFollowerRatio: null,
    publishedWithinDays: null,
    perPlatformLimit: 2,
  },
};

async function collect(connector: MockConnector) {
  const records = [];
  for await (const record of connector.search(request, new AbortController().signal)) records.push(record);
  return records;
}

describe("MockConnector recovery mode", () => {
  it("pauses once after a deterministic prefix and returns the full sequence on resume", async () => {
    const records = [
      qualifyingVideo,
      {
        ...qualifyingVideo,
        platformVideoId: "video-002",
        canonicalUrl: "https://www.douyin.com/video/video-002",
      },
    ];
    const connector = new MockConnector("douyin", records, "authenticated", 0, {
      pauseOnceWhenQueryIncludes: "恢复验证",
      pauseAfterRecords: 1,
    });
    const firstRecords: VideoRecord[] = [];

    const firstFailure = await (async () => {
      try {
        for await (const record of connector.search(request, new AbortController().signal)) {
          firstRecords.push(record);
        }
        return null;
      } catch (error) {
        return error;
      }
    })();

    expect(firstRecords).toHaveLength(1);
    expect(firstFailure).toMatchObject({
      reason: "verification-required",
      metadata: {
        platform: "douyin",
        diagnostic: "douyin-verification-required",
        pageUrl: "https://www.douyin.com/search",
      },
    });
    await expect(collect(connector)).resolves.toEqual(records);
  });
});
