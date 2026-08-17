import { describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import path from "node:path";
import { shouldUseDeterministicMockRuntime } from "./runtime-mode";

describe("shouldUseDeterministicMockRuntime", () => {
  it("requires an unpackaged app, explicit mock flag, and explicit isolated E2E data directory", () => {
    const isolated = path.join(process.cwd(), "test-results", "runtime-mode", "analysis-user-data");
    expect(shouldUseDeterministicMockRuntime({ isPackaged: false, args: ["--mock-connectors"], e2eDataDirectory: isolated })).toBe(true);
    expect(shouldUseDeterministicMockRuntime({ isPackaged: false, args: [], e2eDataDirectory: isolated })).toBe(false);
    expect(shouldUseDeterministicMockRuntime({ isPackaged: false, args: ["--mock-connectors"], e2eDataDirectory: undefined })).toBe(false);
    expect(shouldUseDeterministicMockRuntime({ isPackaged: false, args: ["--mock-connectors"], e2eDataDirectory: path.join(tmpdir(), "ordinary-user-data") })).toBe(false);
    expect(shouldUseDeterministicMockRuntime({ isPackaged: false, args: ["--mock-connectors"], e2eDataDirectory: "relative\\radar-e2e-runtime" })).toBe(false);
  });

  it("never enables mocks in a packaged build even with every test switch", () => {
    expect(shouldUseDeterministicMockRuntime({ isPackaged: true, args: ["--mock-connectors"], e2eDataDirectory: path.join(process.cwd(), "test-results", "runtime-mode", "user-data") })).toBe(false);
  });
});
