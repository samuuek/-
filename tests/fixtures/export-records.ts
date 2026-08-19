import type { StoredVideoAnalysis } from "../../electron/db/video-repository";
import type { ExportInput } from "../../electron/export/workbook-builder";
import type { SearchResultRecord } from "../../src/domain/video";
import type { TrendingTopic, TrendingVideo } from "../../src/domain/trending";

const results: SearchResultRecord[] = [
  {
    platform: "douyin", platformVideoId: "video-1", canonicalUrl: "https://www.douyin.com/video/video-1",
    authorPlatformId: "author-1", authorName: "示例作者", authorUrl: "https://www.douyin.com/user/author-1",
    title: "夏日露营攻略", body: "准备装备与路线", contentType: "video", hashtags: ["露营", "夏日"],
    publishedAt: "2026-08-15T08:30:00.000Z", followers: 1_000, likes: 250, comments: 20,
    collections: 30, shares: 10, capturedAt: "2026-08-16T09:00:00.000Z",
    matchType: "direct-topic", matchedTerms: ["露营"],
  },
  {
    platform: "xiaohongshu", platformVideoId: null, canonicalUrl: "https://www.xiaohongshu.com/explore/note-2",
    authorPlatformId: null, authorName: "数据不完整作者", authorUrl: "https://www.xiaohongshu.com/user/profile/author-2",
    title: "周末去哪里", body: null, contentType: "video", hashtags: ["周末"], publishedAt: null,
    followers: null, likes: null, comments: null, collections: null, shares: null,
    capturedAt: "2026-08-16T09:05:00.000Z", matchType: "related", matchedTerms: [],
  },
];

const analyses: StoredVideoAnalysis[] = [{
  id: "11111111-1111-4111-8111-111111111111", videoKey: "douyin:https://www.douyin.com/video/video-1", schemaVersion: 1,
  completeness: "full", sourceMode: "caption", modelIdentifier: "qwen2.5:3b",
  createdAt: "2026-08-16T10:00:00.000Z", updatedAt: "2026-08-16T10:00:00.000Z",
  analysis: {
    completeness: "full", sourceText: { mode: "caption", text: "公开字幕文本" }, summary: "露营准备清单",
    audience: ["露营新手"], contentType: "攻略", hook: "三个常见错误", structure: [{ section: "开场", purpose: "提出问题", evidence: "三个常见错误" }],
    emotions: ["期待"], painPoints: ["装备繁杂"], benefits: ["少走弯路"], callToAction: "收藏清单",
    script: "公开字幕文本", viralFactors: ["清单化"], reusableFormula: "问题+清单+行动", warnings: [],
  },
}];

const trendingTopics: TrendingTopic[] = [{
  rank: 1, name: "露营", platforms: ["douyin", "xiaohongshu"], relatedVideoCount: 2,
  totalVisibleInteractions: 330, trend: 0.25, heatScore: 88.5, completeness: { available: 4, expected: 4, ratio: 1 },
}];

const trendingVideos: TrendingVideo[] = [{
  ...results[0]!, videoKey: "douyin:video-1", rank: 1, likeFollowerRatio: 0.25, freshness: 0.8,
  normalizedMetrics: { likes: 1, comments: 1, likeFollowerRatio: 1, freshness: 0.8 },
  heatScore: 91.2, completeness: { available: 4, expected: 4, ratio: 1 },
}];

export const exportFixture: ExportInput = {
  results, analyses, trendingTopics, trendingVideos,
  trendingContext: { scope: "all", window: "7d", capturedAt: "2026-08-16T11:00:00.000Z" },
  searchConditions: {
    query: "露营", hashtags: ["周末", "露营"], platforms: ["douyin", "xiaohongshu"],
    maxFollowers: 50_000, minLikes: 100, minLikeFollowerRatio: 0.1, publishedWithinDays: 7, perPlatformLimit: 20,
  },
  scope: "current-filter", generatedAt: "2026-08-16T12:00:00.000Z",
};
