export type LogLevel = "info" | "warn" | "error";

export type LogPlatform = "douyin" | "xiaohongshu";
export type LogCountKey =
  | "scanned"
  | "matched"
  | "results"
  | "analyses"
  | "trendingTopics"
  | "trendingVideos"
  | "topics"
  | "videos"
  | "processed"
  | "succeeded"
  | "failed"
  | "total";
export type LogCounts = Partial<Record<LogCountKey, number>>;

export interface LogFields {
  platform?: LogPlatform;
  errorCode?: string;
  counts?: LogCounts;
  durationMs?: number;
  appVersion?: string;
  connectorVersion?: string;
}

export interface StructuredLogger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

interface LoggerOptions {
  write?(line: string): void;
  now?(): Date;
}

const SAFE_EVENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SAFE_ERROR_CODE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const SAFE_VERSION = /^[A-Za-z0-9]+(?:[A-Za-z0-9._+-]*[A-Za-z0-9])?$/;
const MAX_EVENT_LENGTH = 80;
const MAX_ERROR_CODE_LENGTH = 80;
const MAX_VERSION_LENGTH = 64;
const COUNT_KEYS = new Set<LogCountKey>([
  "scanned", "matched", "results", "analyses", "trendingTopics", "trendingVideos",
  "topics", "videos", "processed", "succeeded", "failed", "total",
]);

function safeString(value: unknown, pattern: RegExp, maxLength: number): string | undefined {
  return typeof value === "string" && value.length <= maxLength && pattern.test(value) ? value : undefined;
}

function normalizeCounts(value: unknown): LogCounts | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  let keys: string[];
  try { keys = Object.keys(value); } catch { return undefined; }
  if (keys.length === 0 || keys.some((key) => !COUNT_KEYS.has(key as LogCountKey))) return undefined;
  const normalized: LogCounts = {};
  try {
    for (const key of keys as LogCountKey[]) {
      const count = (value as Record<string, unknown>)[key];
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return undefined;
      normalized[key] = count;
    }
  } catch {
    return undefined;
  }
  return normalized;
}

function normalizeFields(fields: LogFields | undefined): Record<string, unknown> {
  if (fields === undefined || fields === null || typeof fields !== "object") return {};
  const normalized: Record<string, unknown> = {};
  try {
    if (Object.prototype.hasOwnProperty.call(fields, "platform") && (fields.platform === "douyin" || fields.platform === "xiaohongshu")) {
      normalized.platform = fields.platform;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "errorCode")) {
      const errorCode = safeString(fields.errorCode, SAFE_ERROR_CODE, MAX_ERROR_CODE_LENGTH);
      if (errorCode !== undefined) normalized.errorCode = errorCode;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "counts")) {
      const counts = normalizeCounts(fields.counts);
      if (counts !== undefined) normalized.counts = counts;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "durationMs")
      && typeof fields.durationMs === "number" && Number.isFinite(fields.durationMs) && fields.durationMs >= 0) {
      normalized.durationMs = fields.durationMs;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "appVersion")) {
      const appVersion = safeString(fields.appVersion, SAFE_VERSION, MAX_VERSION_LENGTH);
      if (appVersion !== undefined) normalized.appVersion = appVersion;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "connectorVersion")) {
      const connectorVersion = safeString(fields.connectorVersion, SAFE_VERSION, MAX_VERSION_LENGTH);
      if (connectorVersion !== undefined) normalized.connectorVersion = connectorVersion;
    }
  } catch {
    return {};
  }
  return normalized;
}

export function createRedactingLogger(options: LoggerOptions = {}): StructuredLogger {
  const write = options.write ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const now = options.now ?? (() => new Date());
  const log = (level: LogLevel, event: string, fields?: LogFields) => {
    try {
      if (typeof event !== "string" || event.length > MAX_EVENT_LENGTH || !SAFE_EVENT.test(event)) return;
      const record = { timestamp: now().toISOString(), level, event, fields: normalizeFields(fields) };
      write(JSON.stringify(record));
    } catch {
      // Diagnostics must never crash the product workflow.
    }
  };
  return {
    info: (event, fields) => log("info", event, fields),
    warn: (event, fields) => log("warn", event, fields),
    error: (event, fields) => log("error", event, fields),
  };
}

export const applicationLogger = createRedactingLogger();
