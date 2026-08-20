import type { SecurityLogRecord } from "./repositories.js";

type SafeLogInput = Omit<SecurityLogRecord, "createdAt">;

export type SafeLogSink = {
  write(record: SecurityLogRecord): Promise<void>;
};

/** Logs only a fixed, non-sensitive telemetry shape. */
export class SafeLogger {
  constructor(private readonly sink: SafeLogSink, private readonly now: () => Date = () => new Date()) {}

  async log(input: SafeLogInput) {
    await this.sink.write({
      event: input.event,
      ...(input.code ? { code: input.code } : {}),
      ...(typeof input.count === "number" ? { count: input.count } : {}),
      ...(typeof input.durationMs === "number" ? { durationMs: input.durationMs } : {}),
      createdAt: this.now()
    });
  }
}
