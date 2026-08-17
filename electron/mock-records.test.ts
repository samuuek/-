import { describe, expect, it } from "vitest";

import { createMockRecords } from "./mock-records";

describe("mock runtime records", () => {
  it("provides at least ten unique topics inside the default seven-day window without future records", () => {
    const referenceTime = Date.parse("2026-08-17T12:00:00.000Z");
    const records = createMockRecords("douyin", 12, referenceTime);
    const start = referenceTime - 7 * 24 * 60 * 60 * 1_000;
    const eligible = records.filter((record) => {
      const publishedAt = Date.parse(record.publishedAt ?? "");
      return publishedAt >= start && publishedAt <= referenceTime;
    });
    const topics = new Set(eligible.flatMap((record) => record.hashtags));

    expect(eligible).toHaveLength(8);
    expect(topics.size).toBeGreaterThanOrEqual(10);
    expect(Math.max(...records.map((record) => Date.parse(record.publishedAt ?? "")))).toBe(referenceTime);
  });
});
