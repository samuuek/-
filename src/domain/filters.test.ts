import { describe, expect, it } from "vitest";
import { DEFAULT_FILTERS, calculateLikeFollowerRatio, matchesSearchFilters } from "./filters";
import { videoStableKey } from "./video";
import { qualifyingVideo, missingFollowersVideo } from "../../tests/fixtures/videos";

describe("low-follower/high-like filtering", () => {
  it("uses the approved defaults", () => {
    expect(DEFAULT_FILTERS).toMatchObject({ maxFollowers: 50_000, minLikes: 10_000, minLikeFollowerRatio: 0.3, publishedWithinDays: 90 });
  });

  it("matches a qualifying record and rejects missing follower data", () => {
    expect(matchesSearchFilters(qualifyingVideo, DEFAULT_FILTERS, new Date("2026-08-16T00:00:00Z"))).toBe(true);
    expect(matchesSearchFilters(missingFollowersVideo, DEFAULT_FILTERS, new Date("2026-08-16T00:00:00Z"))).toBe(false);
  });

  it("rejects a record published after the search time", () => {
    const futureVideo = {
      ...qualifyingVideo,
      publishedAt: "2026-08-17T00:00:00Z",
    };

    expect(matchesSearchFilters(futureVideo, DEFAULT_FILTERS, new Date("2026-08-16T00:00:00Z"))).toBe(false);
  });

  it("never invents a ratio", () => {
    expect(calculateLikeFollowerRatio(12_000, null)).toBeNull();
    expect(calculateLikeFollowerRatio(12_000, 0)).toBeNull();
  });

  it("uses platform and video id as the stable key", () => {
    expect(videoStableKey(qualifyingVideo)).toBe("douyin:video-001");
  });
});
