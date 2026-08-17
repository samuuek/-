import type {
  DataCompleteness,
  NormalizedTrendingMetrics,
  TrendingTopic,
  TrendingVideo,
  TrendingVideoCandidate,
} from "../domain/trending";
import type { Platform } from "../domain/video";
import { videoStableKey } from "../domain/video";

const METRIC_WEIGHTS: Readonly<Record<keyof NormalizedTrendingMetrics, number>> = {
  likes: 0.45,
  comments: 0.25,
  likeFollowerRatio: 0.2,
  freshness: 0.1,
};

const EXPECTED_METRICS = Object.keys(METRIC_WEIGHTS).length;
const PLATFORM_ORDER: Readonly<Record<Platform, number>> = {
  douyin: 0,
  xiaohongshu: 1,
};

function completeness(available: number, expected: number): DataCompleteness {
  return {
    available,
    expected,
    ratio: expected === 0 ? 1 : available / expected,
  };
}

function finiteMetric(value: number | null): number | null {
  return value !== null && Number.isFinite(value) ? value : null;
}

function ratioFor(candidate: TrendingVideoCandidate): number | null {
  const likes = finiteMetric(candidate.likes);
  const followers = finiteMetric(candidate.followers);
  if (likes === null || followers === null || followers <= 0) return null;
  return likes / followers;
}

function freshnessFor(candidate: TrendingVideoCandidate, now: Date): number | null {
  if (!candidate.publishedAt || !Number.isFinite(candidate.windowHours) || candidate.windowHours <= 0) {
    return null;
  }
  const publishedAt = Date.parse(candidate.publishedAt);
  const nowTime = now.getTime();
  if (!Number.isFinite(publishedAt) || !Number.isFinite(nowTime)) return null;
  const ageHours = (nowTime - publishedAt) / 3_600_000;
  return Math.max(0, 1 - ageHours / candidate.windowHours);
}

function normalize(values: readonly (number | null)[]): (number | null)[] {
  const available = values.filter((value): value is number => value !== null);
  if (available.length === 0) return values.map(() => null);
  const min = Math.min(...available);
  const max = Math.max(...available);
  return values.map((value) => {
    if (value === null) return null;
    return min === max ? 1 : (value - min) / (max - min);
  });
}

function publishedTime(video: TrendingVideo): number {
  if (!video.publishedAt) return Number.NEGATIVE_INFINITY;
  const time = Date.parse(video.publishedAt);
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

function compareStableText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function rankTrendingVideos(
  candidates: readonly TrendingVideoCandidate[],
  now: Date,
): TrendingVideo[] {
  const rawMetrics = candidates.map((candidate) => ({
    likes: finiteMetric(candidate.likes),
    comments: finiteMetric(candidate.comments),
    likeFollowerRatio: ratioFor(candidate),
    freshness: freshnessFor(candidate, now),
  }));
  const normalizedByMetric = {
    likes: normalize(rawMetrics.map((metrics) => metrics.likes)),
    comments: normalize(rawMetrics.map((metrics) => metrics.comments)),
    likeFollowerRatio: normalize(rawMetrics.map((metrics) => metrics.likeFollowerRatio)),
    freshness: normalize(rawMetrics.map((metrics) => metrics.freshness)),
  } satisfies Record<keyof NormalizedTrendingMetrics, (number | null)[]>;

  const scored = candidates.map<TrendingVideo>((candidate, index) => {
    const normalizedMetrics: NormalizedTrendingMetrics = {
      likes: normalizedByMetric.likes[index],
      comments: normalizedByMetric.comments[index],
      likeFollowerRatio: normalizedByMetric.likeFollowerRatio[index],
      freshness: normalizedByMetric.freshness[index],
    };
    let weightedScore = 0;
    let availableWeight = 0;
    let available = 0;
    for (const metric of Object.keys(METRIC_WEIGHTS) as (keyof NormalizedTrendingMetrics)[]) {
      const value = normalizedMetrics[metric];
      if (value === null) continue;
      const weight = METRIC_WEIGHTS[metric];
      weightedScore += value * weight;
      availableWeight += weight;
      available += 1;
    }
    const { windowHours: _windowHours, ...record } = candidate;
    return {
      ...record,
      videoKey: videoStableKey(candidate),
      rank: 0,
      likeFollowerRatio: rawMetrics[index].likeFollowerRatio,
      freshness: rawMetrics[index].freshness,
      normalizedMetrics,
      heatScore: availableWeight === 0 ? 0 : weightedScore / availableWeight,
      completeness: completeness(available, EXPECTED_METRICS),
    };
  });

  scored.sort((left, right) => (
    right.heatScore - left.heatScore
    || publishedTime(right) - publishedTime(left)
    || compareStableText(left.videoKey, right.videoKey)
  ));
  return scored.map((video, index) => ({ ...video, rank: index + 1 }));
}

function normalizeHashtag(value: string): string | null {
  const trimmed = value.trim();
  const withoutHash = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  const normalized = withoutHash.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function visibleInteractions(video: TrendingVideo): { sum: number; available: number } {
  return [video.likes, video.comments, video.collections, video.shares]
    .reduce<{ sum: number; available: number }>((result, value) => {
      const metric = finiteMetric(value);
      return metric === null
        ? result
        : { sum: result.sum + metric, available: result.available + 1 };
    }, { sum: 0, available: 0 });
}

export function aggregateTrendingTopics(videos: readonly TrendingVideo[]): TrendingTopic[] {
  const groups = new Map<string, TrendingVideo[]>();
  for (const video of videos) {
    const uniqueTopics = new Set(video.hashtags.map(normalizeHashtag).filter((topic): topic is string => topic !== null));
    for (const topic of uniqueTopics) {
      const related = groups.get(topic) ?? [];
      related.push(video);
      groups.set(topic, related);
    }
  }

  const topics = [...groups.entries()].map<TrendingTopic>(([name, related]) => {
    const topScores = related.map((video) => video.heatScore).sort((a, b) => b - a).slice(0, 3);
    const meanTopThree = topScores.reduce((sum, score) => sum + score, 0) / topScores.length;
    const available = related.reduce((sum, video) => sum + video.completeness.available, 0);
    const expected = related.reduce((sum, video) => sum + video.completeness.expected, 0);
    const platforms = [...new Set(related.map((video) => video.platform))]
      .sort((left, right) => PLATFORM_ORDER[left] - PLATFORM_ORDER[right]);
    const interactions = related.reduce(
      (result, video) => {
        const visible = visibleInteractions(video);
        return { sum: result.sum + visible.sum, available: result.available + visible.available };
      },
      { sum: 0, available: 0 },
    );
    return {
      rank: 0,
      name,
      platforms,
      relatedVideoCount: related.length,
      totalVisibleInteractions: interactions.available === 0 ? null : interactions.sum,
      trend: null,
      heatScore: meanTopThree + 0.05 * Math.log1p(related.length),
      completeness: completeness(available, expected),
    };
  });

  topics.sort((left, right) => (
    right.heatScore - left.heatScore
    || compareStableText(left.name, right.name)
  ));
  return topics.map((topic, index) => ({ ...topic, rank: index + 1 }));
}
