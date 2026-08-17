export type LogLevel = "info" | "warn" | "error";

export interface LogFields {
  platform?: unknown;
  errorCode?: unknown;
  counts?: unknown;
  durationMs?: unknown;
  appVersion?: unknown;
  connectorVersion?: unknown;
  taskId?: unknown;
  model?: unknown;
  exitCode?: unknown;
  status?: unknown;
  scope?: unknown;
  recordCount?: unknown;
  details?: unknown;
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

const ALLOWED_FIELDS = new Set<keyof LogFields>([
  "platform", "errorCode", "counts", "durationMs", "appVersion", "connectorVersion",
  "taskId", "model", "exitCode", "status", "scope", "recordCount", "details",
]);
const SENSITIVE_KEY = /(password|cookie|authorization|token|smscode|prompt|transcript|mediapath)/i;
const SAFE_EVENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UNSERIALIZABLE = "[UNSERIALIZABLE]";

function safeError(error: Error): Record<string, string> {
  const result: Record<string, string> = {
    name: /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(error.name) ? error.name : "Error",
  };
  try {
    const code = (error as Error & { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code)) result.code = code;
  } catch {
    // An Error subclass may expose a throwing getter. Omit it.
  }
  return result;
}

function sanitize(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : UNSERIALIZABLE;
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol" || value === undefined) return UNSERIALIZABLE;
  if (value instanceof Error) return safeError(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? UNSERIALIZABLE : value.toISOString();
  if (typeof value !== "object") return UNSERIALIZABLE;
  if (ancestors.has(value)) return "[CIRCULAR]";
  const nextAncestors = new Set(ancestors).add(value);
  if (Array.isArray(value)) return value.map((item) => sanitize(item, nextAncestors));
  const output: Record<string, unknown> = {};
  let keys: string[];
  try { keys = Object.keys(value); } catch { return UNSERIALIZABLE; }
  for (const key of keys) {
    if (SENSITIVE_KEY.test(key)) {
      output[key] = "[REDACTED]";
      continue;
    }
    try { output[key] = sanitize((value as Record<string, unknown>)[key], nextAncestors); }
    catch { output[key] = UNSERIALIZABLE; }
  }
  return output;
}

function allowlisted(fields: LogFields | undefined): Record<string, unknown> {
  if (fields === undefined || fields === null || typeof fields !== "object") return {};
  const output: Record<string, unknown> = {};
  for (const key of ALLOWED_FIELDS) {
    try {
      if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
      output[key] = SENSITIVE_KEY.test(key) ? "[REDACTED]" : sanitize(fields[key], new Set());
    } catch {
      return {};
    }
  }
  return output;
}

export function createRedactingLogger(options: LoggerOptions = {}): StructuredLogger {
  const write = options.write ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const now = options.now ?? (() => new Date());
  const log = (level: LogLevel, event: string, fields?: LogFields) => {
    if (!SAFE_EVENT.test(event)) return;
    const record = { timestamp: now().toISOString(), level, event, fields: allowlisted(fields) };
    try { write(JSON.stringify(record)); } catch {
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
