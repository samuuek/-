import { describe, expect, it } from "vitest";

import { cloudResponseSchema, parseCloudRequest } from "./contracts.js";
import { accountStatusSchema, normalizedVideoSchema } from "./domain.js";

describe("parseCloudRequest", () => {
  it("rejects unknown top-level fields", () => {
    expect(() =>
      parseCloudRequest({
        operation: "search/videos",
        payload: { keyword: "穿搭", page: 1 },
        extra: true
      })
    ).toThrow();
  });

  it("rejects blank search keywords", () => {
    expect(() =>
      parseCloudRequest({
        operation: "search/videos",
        payload: { keyword: "", page: 1 }
      })
    ).toThrow();
  });

  it("accepts favorites list pagination requests", () => {
    expect(
      parseCloudRequest({
        operation: "favorites/list",
        payload: { page: 1 }
      })
    ).toEqual({
      operation: "favorites/list",
      payload: { page: 1 }
    });
  });
});

describe("fixture-only public schemas", () => {
  const officialModeVideo = {
    platform: "douyin",
    contentId: "video-1",
    title: "SYNTHETIC FIXTURE",
    authorName: "author",
    coverUrl: "https://example.com/cover.jpg",
    officialUrl: "https://www.douyin.com/video/1",
    publishedAt: "2026-08-20T00:00:00.000Z",
    metrics: {},
    dataMode: "douyin-official"
  } as const;

  it("rejects normalized videos with official mode", () => {
    expect(() => normalizedVideoSchema.parse(officialModeVideo)).toThrow();
  });

  it("rejects account status with official mode", () => {
    expect(() =>
      accountStatusSchema.parse({
        authenticated: true,
        allowed: true,
        requestState: "approved",
        dataMode: "douyin-official"
      })
    ).toThrow();
  });

  it("rejects search responses with official mode", () => {
    expect(() =>
      cloudResponseSchema.parse({
        ok: true,
        operation: "search/videos",
        data: {
          items: [officialModeVideo],
          page: 1,
          hasMore: false,
          dataMode: "douyin-official"
        }
      })
    ).toThrow();
  });
});
