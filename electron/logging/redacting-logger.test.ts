import { describe, expect, it, vi } from "vitest";

import { createRedactingLogger } from "./redacting-logger";

function harness() {
  const lines: string[] = [];
  const logger = createRedactingLogger({
    write: (line) => { lines.push(line); },
    now: () => new Date("2026-08-17T10:00:00.000Z"),
  });
  return { logger, lines, record: () => JSON.parse(lines.at(-1)!) as Record<string, unknown> };
}

describe("createRedactingLogger", () => {
  it("drops arbitrary structures so benign keys cannot carry paths, prompts, transcripts, or URL tokens", () => {
    const { logger, lines, record } = harness();

    logger.info("analysis-started", {
      platform: "douyin",
      details: {
        path: "C:\\Users\\Alice\\private.wav",
        content: "PRIVATE TRANSCRIPT",
        url: "https://example.test/video?token=SECRET_TOKEN",
      },
      counts: { scanned: 2, message: "PRIVATE PROMPT" },
      payload: { cookie: "SECRET_COOKIE" },
    } as never);

    expect(lines).toHaveLength(1);
    expect(JSON.stringify(record())).not.toMatch(/Alice|private\.wav|PRIVATE TRANSCRIPT|SECRET_TOKEN|PRIVATE PROMPT|SECRET_COOKIE/);
    expect(record()).toMatchObject({
      timestamp: "2026-08-17T10:00:00.000Z",
      level: "info",
      event: "analysis-started",
      fields: { platform: "douyin" },
    });
  });

  it("drops Error objects while retaining only a validated explicit error code", () => {
    const { logger, record } = harness();
    const error = Object.assign(new Error("request failed with PRIVATE TRANSCRIPT"), { code: "E_MODEL" });

    logger.error("analysis-failed", { errorCode: "model-error", error } as never);

    expect(JSON.stringify(record())).not.toContain("PRIVATE TRANSCRIPT");
    expect(record()).toMatchObject({ fields: { errorCode: "model-error" } });
  });

  it("drops cycles, bigint, functions, symbols, and throwing getters without throwing", () => {
    const { logger, record } = harness();
    const cyclic: Record<string, unknown> = { count: 2n, callback: () => undefined, marker: Symbol("private") };
    cyclic.self = cyclic;
    Object.defineProperty(cyclic, "broken", { enumerable: true, get: () => { throw new Error("getter secret"); } });

    expect(() => logger.warn("export-warning", { platform: "douyin", counts: cyclic } as never)).not.toThrow();
    expect(record()).toMatchObject({ fields: { platform: "douyin" } });
  });

  it("treats a hostile Proxy fields object as empty instead of interrupting the caller", () => {
    const { logger, record } = harness();
    const hostile = new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error("proxy secret"); } });

    expect(() => logger.warn("search-warning", hostile)).not.toThrow();
    expect(record()).toMatchObject({ event: "search-warning", fields: {} });
  });

  it("emits only allowlisted top-level fields and a validated event envelope", () => {
    const { logger, record } = harness();
    logger.info("search-completed", {
      platform: "xiaohongshu", counts: { scanned: 20, matched: 5 }, durationMs: 125,
      connectorVersion: "xhs-v1", appVersion: "0.1.0", prompt: "must-not-appear", arbitrary: "drop-me",
    } as never);

    expect(record()).toEqual({
      timestamp: "2026-08-17T10:00:00.000Z",
      level: "info",
      event: "search-completed",
      fields: {
        platform: "xiaohongshu", counts: { scanned: 20, matched: 5 }, durationMs: 125,
        connectorVersion: "xhs-v1", appVersion: "0.1.0",
      },
    });
  });

  it("normalizes every allowed field and drops invalid values rather than coercing them", () => {
    const { logger, record } = harness();
    logger.info("search-completed", {
      platform: "douyin",
      errorCode: "connector-timeout",
      counts: { scanned: 20, matched: 5, results: 5 },
      durationMs: 125.5,
      appVersion: "0.1.0-beta.1",
      connectorVersion: "douyin-v2.4",
    });
    expect(record()).toMatchObject({ fields: {
      platform: "douyin",
      errorCode: "connector-timeout",
      counts: { scanned: 20, matched: 5, results: 5 },
      durationMs: 125.5,
      appVersion: "0.1.0-beta.1",
      connectorVersion: "douyin-v2.4",
    } });

    logger.warn("search-warning", {
      platform: "unknown",
      errorCode: "https://example.test/?token=SECRET",
      counts: { scanned: 2, message: "PRIVATE TRANSCRIPT" },
      durationMs: -1,
      appVersion: "C:\\private\\app.exe",
      connectorVersion: "PRIVATE PROMPT",
    } as never);
    expect(record()).toMatchObject({ fields: {} });
    expect(JSON.stringify(record())).not.toMatch(/SECRET|PRIVATE|app\.exe/);
  });

  it("never calls the sink with an invalid event name", () => {
    const write = vi.fn();
    const logger = createRedactingLogger({ write });

    logger.info("prompt=private value", { platform: "douyin" });
    logger.info("a".repeat(81), { platform: "douyin" });

    expect(write).not.toHaveBeenCalled();
  });
});
