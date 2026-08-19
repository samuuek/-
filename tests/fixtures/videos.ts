import type { VideoRecord } from "../../src/domain/video";

export const qualifyingVideo: VideoRecord = {
  platform: "douyin",
  platformVideoId: "video-001",
  canonicalUrl: "https://www.douyin.com/video/video-001",
  authorPlatformId: "author-001",
  authorName: "Qualified creator",
  authorUrl: "https://www.douyin.com/user/author-001",
  title: "A qualifying video",
  body: null,
  contentType: "video",
  hashtags: ["inspiration"],
  publishedAt: "2026-08-01T00:00:00Z",
  followers: 40_000,
  likes: 12_000,
  comments: 200,
  collections: 100,
  shares: 50,
  capturedAt: "2026-08-16T00:00:00Z",
};

export const missingFollowersVideo: VideoRecord = {
  ...qualifyingVideo,
  platformVideoId: "video-002",
  canonicalUrl: "https://www.douyin.com/video/video-002",
  followers: null,
};
