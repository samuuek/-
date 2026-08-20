type SafeLogInput = {
  event: "request_completed" | "request_rejected" | "internal_failure";
  code?: "ACCESS_DENIED" | "INVALID_REQUEST" | "NOT_FOUND" | "RATE_LIMITED" | "SERVICE_UNAVAILABLE";
  count?: number;
  durationMs?: number;
};

type SafeLogSink = {
  write(line: string): void;
};

/** Logs only a fixed, non-sensitive telemetry shape. */
export class SafeLogger {
  readonly lines: string[] = [];

  constructor(private readonly sink?: SafeLogSink) {}

  log(input: SafeLogInput) {
    const line = JSON.stringify({
      event: input.event,
      ...(input.code ? { code: input.code } : {}),
      ...(typeof input.count === "number" ? { count: input.count } : {}),
      ...(typeof input.durationMs === "number" ? { durationMs: input.durationMs } : {})
    });

    this.lines.push(line);
    this.sink?.write(line);
  }
}
