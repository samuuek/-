export type LogLevel = "info" | "warn" | "error";

export const LOG_EVENTS = [
  "local-model-generation-started",
  "local-model-generation-completed",
  "local-model-generation-failed",
  "local-asr-process-error",
  "local-asr-stream-error",
  "local-asr-process-failed",
] as const;
export type LogEvent = (typeof LOG_EVENTS)[number];

export const LOG_ERROR_CODES = ["connector-timeout", "model-error"] as const;
export type LogErrorCode = (typeof LOG_ERROR_CODES)[number];

export const LOG_CONNECTOR_VERSIONS = [
  "douyin-visible-trending-v1",
  "xiaohongshu-visible-trending-v1",
] as const;
export type LogConnectorVersion = (typeof LOG_CONNECTOR_VERSIONS)[number];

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
  errorCode?: LogErrorCode;
  counts?: LogCounts;
  durationMs?: number;
  appVersion?: string;
  connectorVersion?: LogConnectorVersion;
}

export interface StructuredLogger {
  info(event: LogEvent, fields?: LogFields): void;
  warn(event: LogEvent, fields?: LogFields): void;
  error(event: LogEvent, fields?: LogFields): void;
}

interface LoggerOptions {
  write?(line: string): void;
  now?(): Date;
}

const KNOWN_EVENTS: ReadonlySet<string> = new Set(LOG_EVENTS);
const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set(LOG_ERROR_CODES);
const KNOWN_CONNECTOR_VERSIONS: ReadonlySet<string> = new Set(LOG_CONNECTOR_VERSIONS);
const SAFE_APP_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)(?:\.(?:0|[1-9]\d*))?)?$/;
const MAX_VERSION_LENGTH = 64;
const COUNT_KEYS = new Set<LogCountKey>([
  "scanned", "matched", "results", "analyses", "trendingTopics", "trendingVideos",
  "topics", "videos", "processed", "succeeded", "failed", "total",
]);

function knownString<T extends string>(value: unknown, known: ReadonlySet<string>): T | undefined {
  return typeof value === "string" && known.has(value) ? value as T : undefined;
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
    if (Object.prototype.hasOwnProperty.call(fields, "platform")) {
      const platform = fields.platform;
      if (platform === "douyin" || platform === "xiaohongshu") normalized.platform = platform;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "errorCode")) {
      const errorCode = knownString<LogErrorCode>(fields.errorCode, KNOWN_ERROR_CODES);
      if (errorCode !== undefined) normalized.errorCode = errorCode;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "counts")) {
      const counts = normalizeCounts(fields.counts);
      if (counts !== undefined) normalized.counts = counts;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "durationMs")) {
      const durationMs = fields.durationMs;
      if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0) normalized.durationMs = durationMs;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "appVersion")) {
      const appVersion = fields.appVersion;
      const safeAppVersion = typeof appVersion === "string" && appVersion.length <= MAX_VERSION_LENGTH && SAFE_APP_VERSION.test(appVersion)
        ? appVersion
        : undefined;
      if (safeAppVersion !== undefined) normalized.appVersion = safeAppVersion;
    }
    if (Object.prototype.hasOwnProperty.call(fields, "connectorVersion")) {
      const connectorVersion = knownString<LogConnectorVersion>(fields.connectorVersion, KNOWN_CONNECTOR_VERSIONS);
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
  const log = (level: LogLevel, event: LogEvent, fields?: LogFields) => {
    try {
      if (!KNOWN_EVENTS.has(event)) return;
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
