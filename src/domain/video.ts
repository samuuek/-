export type Platform = "douyin" | "xiaohongshu";

export interface VideoRecord {
  platform: Platform;
  platformVideoId: string | null;
  canonicalUrl: string;
  authorPlatformId: string | null;
  authorName: string;
  authorUrl: string;
  title: string;
  body: string | null;
  contentType: string | null;
  hashtags: string[];
  publishedAt: string | null;
  followers: number | null;
  likes: number | null;
  comments: number | null;
  collections: number | null;
  shares: number | null;
  capturedAt: string;
}

export type SearchMatchType = "direct-topic" | "hashtag" | "related";

export interface SearchMatchMetadata {
  matchType: SearchMatchType;
  matchedTerms: string[];
}

export interface SearchResultRecord extends VideoRecord, SearchMatchMetadata {}

export interface SearchFilters {
  platforms: Platform[];
  maxFollowers: number | null;
  minLikes: number | null;
  minLikeFollowerRatio: number | null;
  publishedWithinDays: number | null;
  perPlatformLimit: number;
}

export function videoStableKey(video: VideoRecord): string {
  return `${video.platform}:${video.platformVideoId ?? video.canonicalUrl}`;
}
