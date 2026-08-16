import type { SearchFilters, VideoRecord } from "./video";

export const DEFAULT_FILTERS: SearchFilters = {
  platforms: ["douyin", "xiaohongshu"],
  maxFollowers: 50_000,
  minLikes: 10_000,
  minLikeFollowerRatio: 0.3,
  publishedWithinDays: 90,
  perPlatformLimit: 50,
};

export function calculateLikeFollowerRatio(
  likes: number | null,
  followers: number | null,
): number | null {
  if (likes === null || followers === null || followers <= 0) {
    return null;
  }

  return likes / followers;
}

export function matchesSearchFilters(
  video: VideoRecord,
  filters: SearchFilters,
  now: Date,
): boolean {
  if (!filters.platforms.includes(video.platform)) {
    return false;
  }

  if (filters.maxFollowers !== null && (video.followers === null || video.followers > filters.maxFollowers)) {
    return false;
  }

  if (filters.minLikes !== null && (video.likes === null || video.likes < filters.minLikes)) {
    return false;
  }

  if (filters.minLikeFollowerRatio !== null) {
    const ratio = calculateLikeFollowerRatio(video.likes, video.followers);
    if (ratio === null || ratio < filters.minLikeFollowerRatio) {
      return false;
    }
  }

  if (filters.publishedWithinDays !== null) {
    if (video.publishedAt === null) {
      return false;
    }

    const publishedAt = new Date(video.publishedAt);
    if (Number.isNaN(publishedAt.getTime())) {
      return false;
    }

    if (publishedAt > now) {
      return false;
    }

    const earliestPublishedAt = new Date(now.getTime());
    earliestPublishedAt.setUTCDate(earliestPublishedAt.getUTCDate() - filters.publishedWithinDays);
    if (publishedAt < earliestPublishedAt) {
      return false;
    }
  }

  return true;
}
