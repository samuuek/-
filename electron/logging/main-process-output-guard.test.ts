import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

import { bootstrapMainProcess } from "./main-process-bootstrap";
import { installMainProcessOutputGuards } from "./main-process-output-guard";

class ErrorStream extends EventEmitter {}

describe("installMainProcessOutputGuards", () => {
  it("keeps the packaged main process alive when an inherited output pipe closes", () => {
    const stdout = new ErrorStream();
    const stderr = new ErrorStream();
    installMainProcessOutputGuards({ stdout, stderr });

    const brokenPipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });

    expect(() => stdout.emit("error", brokenPipe)).not.toThrow();
    expect(() => stderr.emit("error", brokenPipe)).not.toThrow();
  });

  it("does not hide unrelated stream failures", () => {
    const stdout = new ErrorStream();
    const stderr = new ErrorStream();
    installMainProcessOutputGuards({ stdout, stderr });

    const unexpected = Object.assign(new Error("unexpected stream failure"), { code: "ECONNRESET" });

    expect(() => stdout.emit("error", unexpected)).toThrow("unexpected stream failure");
  });

  it("installs the guard before loading the application entry", () => {
    const stdout = new ErrorStream();
    const stderr = new ErrorStream();
    let applicationLoaded = false;

    expect(() => bootstrapMainProcess(() => {
      stdout.emit("error", Object.assign(new Error("write EPIPE during import"), { code: "EPIPE" }));
      applicationLoaded = true;
    }, { stdout, stderr })).not.toThrow();

    expect(applicationLoaded).toBe(true);
  });
});
