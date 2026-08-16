import type { VideoRecord } from "../../domain/video";

const DOUYIN_ORIGIN = "https://www.douyin.com";
const CHINA_TIME_ZONE_OFFSET_MS = 8 * 60 * 60 * 1_000;

export interface DouyinCardSnapshot {
  videoHref: string | null;
  authorHref: string | null;
  authorName: string | null;
  title: string | null;
  body: string | null;
  hashtags: string[];
  publishedText: string | null;
  followersText: string | null;
  likesText: string | null;
  commentsText: string | null;
}

export interface DouyinParserOptions {
  now?: Date;
}

export class DouyinCardParseError extends Error {
  readonly name = "DouyinCardParseError";
}

function normalizedText(value: string | null | undefined): string | null {
  const normalized = value?.replace(/\s+/g, " ").trim() ?? "";
  return normalized.length > 0 ? normalized : null;
}

function isOfficialDouyinHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "douyin.com" || host.endsWith(".douyin.com");
}

function officialUrl(value: string | null, expectedPath: RegExp, description: string): {
  canonicalUrl: string;
  platformId: string | null;
} {
  if (value === null) throw new DouyinCardParseError(`Missing official Douyin ${description} URL`);
  let parsed: URL;
  try {
    parsed = new URL(value, DOUYIN_ORIGIN);
  } catch {
    throw new DouyinCardParseError(`Invalid official Douyin ${description} URL`);
  }
  if (parsed.protocol !== "https:" || !isOfficialDouyinHost(parsed.hostname)) {
    throw new DouyinCardParseError(`Invalid official Douyin ${description} URL`);
  }
  const match = expectedPath.exec(parsed.pathname);
  if (match === null) throw new DouyinCardParseError(`Invalid official Douyin ${description} URL`);
  let platformId: string | null;
  try {
    platformId = match[1] === undefined ? null : decodeURIComponent(match[1]);
  } catch {
    throw new DouyinCardParseError(`Invalid official Douyin ${description} URL`);
  }
  const pathname = platformId === null
    ? parsed.pathname.replace(/\/$/, "")
    : parsed.pathname.replace(match[1]!, encodeURIComponent(platformId)).replace(/\/$/, "");
  return { canonicalUrl: `${DOUYIN_ORIGIN}${pathname}`, platformId };
}

function metricText(value: string | null, label: RegExp): string | null {
  const normalized = normalizedText(value);
  return normalized === null ? null : normalized.replace(label, "").trim();
}

export function parseChineseCount(value: string | null | undefined): number | null {
  const normalized = normalizedText(value)?.toLowerCase();
  if (normalized == null) return null;
  const match = /^(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,3}))?\s*(万|w|k)?\+?$/.exec(normalized);
  if (match === null || (match[2] !== undefined && match[3] === undefined)) return null;
  const whole = match[1];
  if (whole === undefined) return null;
  const numeric = Number(`${whole.replace(/,/g, "")}${match[2] === undefined ? "" : `.${match[2]}`}`);
  const multiplier = match[3] === "万" || match[3] === "w" ? 10_000 : match[3] === "k" ? 1_000 : 1;
  const result = numeric * multiplier;
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

function chinaDateParts(now: Date): { year: number; month: number; day: number } {
  const china = new Date(now.getTime() + CHINA_TIME_ZONE_OFFSET_MS);
  return {
    year: china.getUTCFullYear(),
    month: china.getUTCMonth() + 1,
    day: china.getUTCDate(),
  };
}

function chinaLocalToIso(year: number, month: number, day: number, hour: number, minute: number): string | null {
  const timestamp = Date.UTC(year, month - 1, day, hour, minute) - CHINA_TIME_ZONE_OFFSET_MS;
  const china = new Date(timestamp + CHINA_TIME_ZONE_OFFSET_MS);
  if (
    china.getUTCFullYear() !== year
    || china.getUTCMonth() + 1 !== month
    || china.getUTCDate() !== day
    || china.getUTCHours() !== hour
    || china.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return new Date(timestamp).toISOString();
}

export function parseDouyinPublishedAt(value: string | null | undefined, now: Date): string | null {
  const normalized = normalizedText(value);
  if (normalized === null || Number.isNaN(now.getTime())) return null;

  const relative = /^(\d+)\s*(分钟|小时|天)前$/.exec(normalized);
  if (relative !== null) {
    const amount = Number(relative[1]);
    if (!Number.isSafeInteger(amount) || amount < 0) return null;
    const unitMs = relative[2] === "分钟" ? 60_000 : relative[2] === "小时" ? 3_600_000 : 86_400_000;
    const result = new Date(now.getTime() - amount * unitMs);
    return Number.isNaN(result.getTime()) ? null : result.toISOString();
  }

  const yesterday = /^昨天\s+(\d{1,2}):(\d{2})$/.exec(normalized);
  if (yesterday !== null) {
    const current = chinaDateParts(now);
    const yesterdayUtc = new Date(Date.UTC(current.year, current.month - 1, current.day - 1));
    return chinaLocalToIso(
      yesterdayUtc.getUTCFullYear(),
      yesterdayUtc.getUTCMonth() + 1,
      yesterdayUtc.getUTCDate(),
      Number(yesterday[1]),
      Number(yesterday[2]),
    );
  }

  const absolute = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{4})年(\d{1,2})月(\d{1,2})日)(?:\s+(\d{1,2}):(\d{2}))?$/.exec(normalized);
  if (absolute === null) return null;
  return chinaLocalToIso(
    Number(absolute[1] ?? absolute[4]),
    Number(absolute[2] ?? absolute[5]),
    Number(absolute[3] ?? absolute[6]),
    Number(absolute[7] ?? 0),
    Number(absolute[8] ?? 0),
  );
}

export function snapshotDouyinSearchCard(element: Element): DouyinCardSnapshot {
  const text = (selector: string) => element.querySelector(selector)?.textContent ?? null;
  const href = (selector: string) => element.querySelector<HTMLAnchorElement>(selector)?.getAttribute("href") ?? null;
  return {
    videoHref: href('[data-field="video-link"]') ?? href('a[href*="/video/"]'),
    authorHref: href('[data-field="author"]') ?? href('a[href*="/user/"]'),
    authorName: text('[data-field="author"]'),
    title: text('[data-field="title"]'),
    body: text('[data-field="body"]'),
    hashtags: [...element.querySelectorAll('[data-field="hashtag"]')].map((node) => node.textContent ?? ""),
    publishedText: text('[data-field="published"]'),
    followersText: text('[data-field="followers"]'),
    likesText: text('[data-field="likes"]'),
    commentsText: text('[data-field="comments"]'),
  };
}

function isElement(value: Element | DouyinCardSnapshot): value is Element {
  return typeof (value as Element).querySelector === "function";
}

export function parseDouyinSearchCard(
  input: Element | DouyinCardSnapshot,
  options: DouyinParserOptions = {},
): VideoRecord {
  const now = options.now ?? new Date();
  const snapshot = isElement(input) ? snapshotDouyinSearchCard(input) : input;
  const video = officialUrl(snapshot.videoHref, /^\/video\/([0-9]+)\/?$/, "video");
  const author = officialUrl(snapshot.authorHref, /^\/user\/([^/]+)\/?$/, "author");
  const authorName = normalizedText(snapshot.authorName);
  const title = normalizedText(snapshot.title);
  if (authorName === null) throw new DouyinCardParseError("Missing Douyin author name");
  if (title === null) throw new DouyinCardParseError("Missing Douyin video title");
  const titleHashtags = [...title.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((match) => match[1] ?? "");
  const hashtags = [...new Set([...snapshot.hashtags, ...titleHashtags]
    .map((hashtag) => normalizedText(hashtag)?.replace(/^#/, "").trim() ?? "")
    .filter((hashtag) => hashtag.length > 0))];

  return {
    platform: "douyin",
    platformVideoId: video.platformId,
    canonicalUrl: video.canonicalUrl,
    authorPlatformId: author.platformId,
    authorName,
    authorUrl: author.canonicalUrl,
    title,
    body: normalizedText(snapshot.body),
    contentType: "video",
    hashtags,
    publishedAt: parseDouyinPublishedAt(snapshot.publishedText, now),
    followers: parseChineseCount(metricText(snapshot.followersText, /^粉丝\s*[:：]?\s*/)),
    likes: parseChineseCount(metricText(snapshot.likesText, /^(?:点赞|获赞)\s*[:：]?\s*/)),
    comments: parseChineseCount(metricText(snapshot.commentsText, /^评论\s*[:：]?\s*/)),
    collections: null,
    shares: null,
    capturedAt: now.toISOString(),
  };
}
