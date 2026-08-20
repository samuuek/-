import { describe, expect, it } from "vitest";

import type { SecurityLogRecord } from "./repositories.js";
import { SafeLogger } from "./safe-logger.js";

describe("SafeLogger", () => {
  it("rejects hostile runtime telemetry outside the fixed safe schema", async () => {
    const records: SecurityLogRecord[] = [];
    const logger = new SafeLogger({ async write(record) { records.push(record); } });
    const hostileInputs: unknown[] = [
      { event: "request_completed\nraw-secret" },
      { event: "request_rejected", code: "ATTACKER_CONTROLLED" },
      { event: "request_completed", count: Number.NaN },
      { event: "request_completed", count: Number.POSITIVE_INFINITY },
      { event: "request_completed", count: -1 },
      { event: "request_completed", count: 1.5 },
      { event: "request_completed", durationMs: Number.NaN },
      { event: "request_completed", durationMs: Number.POSITIVE_INFINITY },
      { event: "request_completed", durationMs: -1 }
    ];

    for (const input of hostileInputs) {
      await expect(logger.log(input as never)).rejects.toThrow(/invalid telemetry/i);
    }

    expect(records).toEqual([]);
  });

  it("writes only an allowlisted finite non-negative telemetry record", async () => {
    const records: SecurityLogRecord[] = [];
    const logger = new SafeLogger(
      { async write(record) { records.push(record); } },
      () => new Date("2026-08-20T00:00:00.000Z")
    );

    await logger.log({
      event: "request_rejected",
      code: "RATE_LIMITED",
      count: 0,
      durationMs: 25.5
    });

    expect(records).toEqual([{
      event: "request_rejected",
      code: "RATE_LIMITED",
      count: 0,
      durationMs: 25.5,
      createdAt: new Date("2026-08-20T00:00:00.000Z")
    }]);
  });
});
