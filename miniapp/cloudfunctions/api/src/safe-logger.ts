import type { SecurityLogRecord } from "./repositories.js";

type SafeLogInput = Omit<SecurityLogRecord, "createdAt">;

const ALLOWED_EVENTS = new Set<SecurityLogRecord["event"]>([
  "request_completed",
  "request_rejected",
  "internal_failure"
]);
const ALLOWED_CODES = new Set<NonNullable<SecurityLogRecord["code"]>>([
  "ACCESS_DENIED",
  "INVALID_REQUEST",
  "NOT_FOUND",
  "RATE_LIMITED",
  "SERVICE_UNAVAILABLE"
]);

export type SafeLogSink = {
  write(record: SecurityLogRecord): Promise<void>;
};

/** Logs only a fixed, non-sensitive telemetry shape. */
export class SafeLogger {
  constructor(private readonly sink: SafeLogSink, private readonly now: () => Date = () => new Date()) {}

  async log(input: SafeLogInput) {
    if (!isSafeLogInput(input)) {
      throw new Error("Invalid telemetry record");
    }
    const createdAt = this.now();
    if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime())) {
      throw new Error("Invalid telemetry record");
    }
    await this.sink.write({
      event: input.event,
      ...(input.code ? { code: input.code } : {}),
      ...(typeof input.count === "number" ? { count: input.count } : {}),
      ...(typeof input.durationMs === "number" ? { durationMs: input.durationMs } : {}),
      createdAt
    });
  }
}

function isSafeLogInput(input: SafeLogInput) {
  if (!input || typeof input !== "object" || !ALLOWED_EVENTS.has(input.event)) return false;
  if (input.code !== undefined && !ALLOWED_CODES.has(input.code)) return false;
  if (input.count !== undefined && !isFiniteNonNegative(input.count, true)) return false;
  if (input.durationMs !== undefined && !isFiniteNonNegative(input.durationMs, false)) return false;
  return true;
}

function isFiniteNonNegative(value: unknown, requireInteger: boolean): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && (!requireInteger || Number.isInteger(value));
}
