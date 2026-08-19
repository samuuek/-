import type { VideoRecord } from "../../domain/video";

const XIAOHONGSHU_ORIGIN = "https://www.xiaohongshu.com";
const CHINA_TIME_ZONE_OFFSET_MS = 8 * 60 * 60 * 1_000;

export interface XiaohongshuCardSnapshot {
  noteHref: string | null;
  authorHref: string | null;
  authorName: string | null;
  title: string | null;
  body: string | null;
  hashtags: string[];
  publishedText: string | null;
  followersText: string | null;
  likesText: string | null;
  commentsText: string | null;
  collectionsText: string | null;
  contentTypeMarker: string | null;
  hasVideoEvidence: boolean;
}

export interface XiaohongshuParserOptions {
  now?: Date;
}

export class XiaohongshuCardParseError extends Error {
  readonly name = "XiaohongshuCardParseError";
}

function normalizedText(value: string | null | undefined): string | null {
  const normalized = value?.replace(/\s+/gu, " ").trim() ?? "";
  return normalized.length > 0 ? normalized : null;
}

function isOfficialXiaohongshuHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "xiaohongshu.com" || host.endsWith(".xiaohongshu.com");
}

function officialUrl(
  value: string | null,
  expectedPath: RegExp,
  canonicalPath: (platformId: string) => string,
  description: string,
): { canonicalUrl: string; platformId: string } {
  if (value === null) throw new XiaohongshuCardParseError(`Missing official Xiaohongshu ${description} URL`);
  let parsed: URL;
  try {
    parsed = new URL(value, XIAOHONGSHU_ORIGIN);
  } catch {
    throw new XiaohongshuCardParseError(`Invalid official Xiaohongshu ${description} URL`);
  }
  if (parsed.protocol !== "https:" || !isOfficialXiaohongshuHost(parsed.hostname)) {
    throw new XiaohongshuCardParseError(`Invalid official Xiaohongshu ${description} URL`);
  }
  const match = expectedPath.exec(parsed.pathname);
  if (match?.[1] === undefined) {
    throw new XiaohongshuCardParseError(`Invalid official Xiaohongshu ${description} URL`);
  }
  let platformId: string;
  try {
    platformId = decodeURIComponent(match[1]);
  } catch {
    throw new XiaohongshuCardParseError(`Invalid official Xiaohongshu ${description} URL`);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(platformId)) {
    throw new XiaohongshuCardParseError(`Invalid official Xiaohongshu ${description} URL`);
  }
  return {
    canonicalUrl: `${XIAOHONGSHU_ORIGIN}${canonicalPath(platformId)}`,
    platformId,
  };
}

function metricText(value: string | null, label: RegExp): string | null {
  const normalized = normalizedText(value);
  return normalized === null ? null : normalized.replace(label, "").trim();
}

export function parseXiaohongshuCount(value: string | null | undefined): number | null {
  const normalized = normalizedText(value)?.toLowerCase();
  if (normalized == null) return null;
  const match = /^(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,3}))?\s*(万|w|k)?$/.exec(normalized);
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

export function parseXiaohongshuPublishedAt(value: string | null | undefined, now: Date): string | null {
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

  const yesterday = /^昨天(?:\s+(\d{1,2}):(\d{2}))?$/.exec(normalized);
  if (yesterday !== null) {
    const current = chinaDateParts(now);
    const yesterdayUtc = new Date(Date.UTC(current.year, current.month - 1, current.day - 1));
    return chinaLocalToIso(
      yesterdayUtc.getUTCFullYear(),
      yesterdayUtc.getUTCMonth() + 1,
      yesterdayUtc.getUTCDate(),
      Number(yesterday[1] ?? 0),
      Number(yesterday[2] ?? 0),
    );
  }

  const monthDay = /^(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(normalized);
  if (monthDay !== null) {
    const current = chinaDateParts(now);
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    const currentOrdinal = Date.UTC(current.year, current.month - 1, current.day);
    const candidateOrdinal = Date.UTC(current.year, month - 1, day);
    const year = candidateOrdinal > currentOrdinal ? current.year - 1 : current.year;
    return chinaLocalToIso(year, month, day, Number(monthDay[3] ?? 0), Number(monthDay[4] ?? 0));
  }

  const absolute = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(normalized);
  if (absolute === null) return null;
  return chinaLocalToIso(
    Number(absolute[1]),
    Number(absolute[2]),
    Number(absolute[3]),
    Number(absolute[4] ?? 0),
    Number(absolute[5] ?? 0),
  );
}

export function classifyXiaohongshuContentType(
  marker: string | null,
  hasVideoEvidence: boolean,
): VideoRecord["contentType"] {
  const normalized = normalizedText(marker)?.toLowerCase();
  if (normalized !== undefined && normalized !== null) {
    if (["video", "video_note", "视频", "视频笔记"].includes(normalized)) return "video";
    if (["image", "image_note", "图文", "图片", "图文笔记"].includes(normalized)) return "image";
    if (["text", "text_note", "文字", "纯文字", "文字笔记"].includes(normalized)) return "text";
  }
  return hasVideoEvidence ? "video" : null;
}

export function snapshotXiaohongshuSearchCard(element: Element): XiaohongshuCardSnapshot {
  const text = (selector: string) => element.querySelector(selector)?.textContent ?? null;
  const href = (selector: string) => element.querySelector<HTMLAnchorElement>(selector)?.getAttribute("href") ?? null;
  const videoEvidence = [...element.querySelectorAll([
    "video",
    ".play-icon",
    '[data-field="video"]',
    '[data-field="play-marker"]',
    '[data-testid*="play"]',
    '[aria-label*="播放"]',
  ].join(","))].some((node) => {
    for (let current: Element | null = node; current !== null; current = current.parentElement) {
      if (current.hasAttribute("hidden") || current.getAttribute("aria-hidden")?.toLowerCase() === "true") {
        return false;
      }
    }
    const visibilityCheck = (node as Element & {
      checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
    }).checkVisibility;
    if (typeof visibilityCheck === "function") {
      try {
        return visibilityCheck.call(node, { checkOpacity: true, checkVisibilityCSS: true });
      } catch {
        return false;
      }
    }
    try {
      const isFiniteNumber = (value: unknown): value is number =>
        typeof value === "number" && Number.isFinite(value);
      const hasPositiveArea = [...node.getClientRects()].some((rect) => {
        const width = isFiniteNumber(rect.width)
          ? rect.width
          : isFiniteNumber(rect.left) && isFiniteNumber(rect.right)
            ? rect.right - rect.left
            : null;
        const height = isFiniteNumber(rect.height)
          ? rect.height
          : isFiniteNumber(rect.top) && isFiniteNumber(rect.bottom)
            ? rect.bottom - rect.top
            : null;
        return width !== null && height !== null && width > 0 && height > 0;
      });
      if (!hasPositiveArea) return false;
    } catch {
      return false;
    }
    const view = node.ownerDocument.defaultView;
    if (view === null) return false;
    for (let current: Element | null = node; current !== null; current = current.parentElement) {
      const style = view.getComputedStyle(current);
      const opacity = style.opacity.trim();
      if (
        style.display === "none"
        || style.visibility === "hidden"
        || style.visibility === "collapse"
        || (opacity.length > 0 && Number(opacity) === 0)
      ) {
        return false;
      }
    }
    return true;
  });
  return {
    noteHref: href('[data-field="note-link"]') ?? href('a[href*="/explore/"]'),
    authorHref: href('[data-field="author"]') ?? href('a[href*="/user/profile/"]'),
    authorName: text('[data-field="author"]') ?? text(".author .name"),
    title: text('[data-field="title"]') ?? text("a.title") ?? text(".title"),
    body: text('[data-field="body"]'),
    hashtags: [...element.querySelectorAll('[data-field="hashtag"]')].map((node) => node.textContent ?? ""),
    publishedText: text('[data-field="published"]') ?? text(".author .time"),
    followersText: text('[data-field="followers"]'),
    likesText: text('[data-field="likes"]') ?? text(".like-wrapper .count"),
    commentsText: text('[data-field="comments"]'),
    collectionsText: text('[data-field="collections"]'),
    contentTypeMarker: element.getAttribute("data-content-type") ?? text('[data-field="content-type"]'),
    hasVideoEvidence: videoEvidence,
  };
}

function isElement(value: Element | XiaohongshuCardSnapshot): value is Element {
  return typeof (value as Element).querySelector === "function";
}

export function parseXiaohongshuSearchCard(
  input: Element | XiaohongshuCardSnapshot,
  options: XiaohongshuParserOptions = {},
): VideoRecord {
  const now = options.now ?? new Date();
  const snapshot = isElement(input) ? snapshotXiaohongshuSearchCard(input) : input;
  const note = officialUrl(
    snapshot.noteHref,
    /^\/explore\/([^/]+)\/?$/,
    (platformId) => `/explore/${encodeURIComponent(platformId)}`,
    "note",
  );
  const author = officialUrl(
    snapshot.authorHref,
    /^\/user\/profile\/([^/]+)\/?$/,
    (platformId) => `/user/profile/${encodeURIComponent(platformId)}`,
    "author",
  );
  const authorName = normalizedText(snapshot.authorName);
  const title = normalizedText(snapshot.title);
  if (authorName === null) throw new XiaohongshuCardParseError("Missing Xiaohongshu author name");
  if (title === null) throw new XiaohongshuCardParseError("Missing Xiaohongshu note title");
  const body = normalizedText(snapshot.body);
  const visibleText = [title, body ?? ""].join(" ");
  const embeddedHashtags = [...visibleText.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((match) => match[1] ?? "");
  const hashtags = [...new Set([...snapshot.hashtags, ...embeddedHashtags]
    .map((hashtag) => normalizedText(hashtag)?.replace(/^#/, "").trim() ?? "")
    .filter((hashtag) => hashtag.length > 0))];

  return {
    platform: "xiaohongshu",
    platformVideoId: note.platformId,
    canonicalUrl: note.canonicalUrl,
    authorPlatformId: author.platformId,
    authorName,
    authorUrl: author.canonicalUrl,
    title,
    body,
    contentType: classifyXiaohongshuContentType(snapshot.contentTypeMarker, snapshot.hasVideoEvidence),
    hashtags,
    publishedAt: parseXiaohongshuPublishedAt(snapshot.publishedText, now),
    followers: parseXiaohongshuCount(metricText(snapshot.followersText, /^粉丝\s*[:：]?\s*/)),
    likes: parseXiaohongshuCount(metricText(snapshot.likesText, /^(?:点赞|获赞)\s*[:：]?\s*/)),
    comments: parseXiaohongshuCount(metricText(snapshot.commentsText, /^评论\s*[:：]?\s*/)),
    collections: parseXiaohongshuCount(metricText(snapshot.collectionsText, /^收藏\s*[:：]?\s*/)),
    shares: null,
    capturedAt: now.toISOString(),
  };
}
