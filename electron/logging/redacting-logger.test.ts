import { describe, expect, it, vi } from "vitest";

import { createRedactingLogger, type StructuredLogger } from "./redacting-logger";

function callerCannotProvideAppVersion(logger: StructuredLogger) {
  // @ts-expect-error Application version is not accepted from per-event fields.
  logger.info("local-model-generation-started", { appVersion: "0.1.0" });
}
void callerCannotProvideAppVersion;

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

    logger.info("local-model-generation-started", {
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
      event: "local-model-generation-started",
      fields: { platform: "douyin" },
    });
  });

  it("drops Error objects while retaining only a validated explicit error code", () => {
    const { logger, record } = harness();
    const error = Object.assign(new Error("request failed with PRIVATE TRANSCRIPT"), { code: "E_MODEL" });

    logger.error("local-model-generation-failed", { errorCode: "model-error", error } as never);

    expect(JSON.stringify(record())).not.toContain("PRIVATE TRANSCRIPT");
    expect(record()).toMatchObject({ fields: { errorCode: "model-error" } });
  });

  it("drops cycles, bigint, functions, symbols, and throwing getters without throwing", () => {
    const { logger, record } = harness();
    const cyclic: Record<string, unknown> = { count: 2n, callback: () => undefined, marker: Symbol("private") };
    cyclic.self = cyclic;
    Object.defineProperty(cyclic, "broken", { enumerable: true, get: () => { throw new Error("getter secret"); } });

    expect(() => logger.warn("local-asr-stream-error", { platform: "douyin", counts: cyclic } as never)).not.toThrow();
    expect(record()).toMatchObject({ fields: { platform: "douyin" } });
  });

  it("treats a hostile Proxy fields object as empty instead of interrupting the caller", () => {
    const { logger, record } = harness();
    const hostile = new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error("proxy secret"); } });

    expect(() => logger.warn("local-asr-process-error", hostile)).not.toThrow();
    expect(record()).toMatchObject({ event: "local-asr-process-error", fields: {} });
  });

  it("reads accessor-backed scalar fields only once before validation", () => {
    const { logger, record } = harness();
    let platformRead = 0;
    let durationRead = 0;
    const fields = {
      get platform() { return platformRead++ === 0 ? "douyin" : "private-transcript"; },
      get durationMs() { return durationRead++ === 0 ? 12 : "authorization-bearer-secret"; },
    };

    logger.info("local-model-generation-started", fields as never);

    expect(record()).toMatchObject({ fields: { platform: "douyin", durationMs: 12 } });
    expect(JSON.stringify(record())).not.toMatch(/private-transcript|authorization-bearer-secret/);
  });

  it("emits only allowlisted top-level fields and a validated event envelope", () => {
    const { logger, record } = harness();
    logger.info("local-model-generation-completed", {
      platform: "xiaohongshu", counts: { scanned: 20, matched: 5 }, durationMs: 125,
      connectorVersion: "xiaohongshu-visible-trending-v1", prompt: "must-not-appear", arbitrary: "drop-me",
    } as never);

    expect(record()).toEqual({
      timestamp: "2026-08-17T10:00:00.000Z",
      level: "info",
      event: "local-model-generation-completed",
      fields: {
        platform: "xiaohongshu", counts: { scanned: 20, matched: 5 }, durationMs: 125,
        connectorVersion: "xiaohongshu-visible-trending-v1",
      },
    });
  });

  it("normalizes every allowed field and drops invalid values rather than coercing them", () => {
    const { logger, record } = harness();
    logger.info("local-model-generation-completed", {
      platform: "douyin",
      errorCode: "connector-timeout",
      counts: { scanned: 20, matched: 5, results: 5 },
      durationMs: 125.5,
      connectorVersion: "douyin-visible-trending-v1",
    });
    expect(record()).toMatchObject({ fields: {
      platform: "douyin",
      errorCode: "connector-timeout",
      counts: { scanned: 20, matched: 5, results: 5 },
      durationMs: 125.5,
      connectorVersion: "douyin-visible-trending-v1",
    } });

    logger.warn("local-asr-process-failed", {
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

    logger.info("prompt=private value" as never, { platform: "douyin" });
    logger.info("a".repeat(81) as never, { platform: "douyin" });
    logger.info("private-transcript" as never, { platform: "douyin" });

    expect(write).not.toHaveBeenCalled();
  });

  it("drops format-valid but unregistered sensitive strings from every field", () => {
    const { logger, record } = harness();

    logger.error("local-model-generation-failed", {
      errorCode: "authorization-bearer-secret",
      appVersion: "bearersecrettoken",
      connectorVersion: "users-alice-private",
    } as never);

    expect(record()).toMatchObject({ event: "local-model-generation-failed", fields: {} });
    expect(JSON.stringify(record())).not.toMatch(/authorization-bearer-secret|bearersecrettoken|users-alice-private/);
  });

  it("drops an unregistered long numeric semver supplied through hostile per-event fields", () => {
    const { logger, record } = harness();
    const numericSecret = "123456789012345678.123456789012345678.123456789012345678";

    logger.info("local-model-generation-started", { appVersion: numericSecret } as never);

    expect(record()).toMatchObject({ event: "local-model-generation-started", fields: {} });
    expect(JSON.stringify(record())).not.toContain(numericSecret);
  });
});
