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
  it("redacts sensitive keys case-insensitively through nested objects and arrays", () => {
    const { logger, lines, record } = harness();

    logger.info("analysis-started", {
      platform: "douyin",
      details: {
        Password: "secret-password",
        COOKIE: "secret-cookie",
        children: [{ authorization: "Bearer secret" }, { accessToken: "secret-token" }],
        smsCODE: "123456",
        Prompt: "private prompt",
        fullTranscript: "private transcript",
        mediaPATH: "C:\\private\\clip.wav",
        safe: "visible",
      },
    });

    expect(lines).toHaveLength(1);
    expect(JSON.stringify(record())).not.toMatch(/secret-password|secret-cookie|Bearer secret|secret-token|123456|private prompt|private transcript|clip\.wav/);
    expect(record()).toMatchObject({
      timestamp: "2026-08-17T10:00:00.000Z",
      level: "info",
      event: "analysis-started",
      fields: {
        platform: "douyin",
        details: {
          Password: "[REDACTED]", COOKIE: "[REDACTED]", smsCODE: "[REDACTED]",
          Prompt: "[REDACTED]", fullTranscript: "[REDACTED]", mediaPATH: "[REDACTED]", safe: "visible",
        },
      },
    });
  });

  it("serializes Error values without leaking their message or stack", () => {
    const { logger, record } = harness();
    const error = Object.assign(new Error("request failed with PRIVATE TRANSCRIPT"), { code: "E_MODEL" });

    logger.error("analysis-failed", { errorCode: "model-error", details: { error } });

    expect(JSON.stringify(record())).not.toContain("PRIVATE TRANSCRIPT");
    expect(record()).toMatchObject({ fields: { errorCode: "model-error", details: { error: { name: "Error", code: "E_MODEL" } } } });
  });

  it("handles cycles, bigint, functions, symbols, and throwing getters without throwing", () => {
    const { logger, record } = harness();
    const cyclic: Record<string, unknown> = { count: 2n, callback: () => undefined, marker: Symbol("private") };
    cyclic.self = cyclic;
    Object.defineProperty(cyclic, "broken", { enumerable: true, get: () => { throw new Error("getter secret"); } });

    expect(() => logger.warn("export-warning", { details: cyclic })).not.toThrow();
    expect(record()).toMatchObject({ fields: { details: {
      count: "[UNSERIALIZABLE]", callback: "[UNSERIALIZABLE]", marker: "[UNSERIALIZABLE]",
      self: "[CIRCULAR]", broken: "[UNSERIALIZABLE]",
    } } });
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

  it("never calls the sink with an invalid event name", () => {
    const write = vi.fn();
    const logger = createRedactingLogger({ write });

    logger.info("prompt=private value", { platform: "douyin" });

    expect(write).not.toHaveBeenCalled();
  });
});
