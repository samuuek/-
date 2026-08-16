import { describe, expect, it } from "vitest";
import { parseCancelRequest, parseListResultsQuery, parseSearchRequest } from "./search-ipc";

const validRequest = {
  query: "职场成长",
  hashtags: ["工作汇报"],
  filters: {
    platforms: ["douyin", "xiaohongshu"],
    maxFollowers: 50_000,
    minLikes: 10_000,
    minLikeFollowerRatio: 0.3,
    publishedWithinDays: 90,
    perPlatformLimit: 50,
  },
};

describe("search IPC validation", () => {
  it("accepts a complete serializable search request", () => {
    expect(parseSearchRequest(validRequest)).toEqual(validRequest);
  });

  it("rejects malformed values at every request boundary", () => {
    expect(() => parseSearchRequest({ ...validRequest, filters: { ...validRequest.filters, perPlatformLimit: 0 } })).toThrow();
    expect(() => parseCancelRequest("")).toThrow();
    expect(() => parseListResultsQuery({ limit: 1_001, offset: 0 })).toThrow();
    expect(() => parseListResultsQuery({ limit: 10, offset: -1 })).toThrow();
  });
});
