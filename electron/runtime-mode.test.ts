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

  it("enables packaged mocks only with the extra packaged-E2E process and environment guard", () => {
    const isolated = path.join(process.cwd(), "test-results", "runtime-mode", "packaged-user-data");
    expect(shouldUseDeterministicMockRuntime({
      isPackaged: true,
      args: ["--mock-connectors", "--packaged-e2e"],
      e2eDataDirectory: isolated,
      packagedE2e: true,
    })).toBe(true);
    expect(shouldUseDeterministicMockRuntime({
      isPackaged: true,
      args: ["--mock-connectors", "--packaged-e2e"],
      e2eDataDirectory: isolated,
      packagedE2e: false,
    })).toBe(false);
    expect(shouldUseDeterministicMockRuntime({
      isPackaged: true,
      args: ["--mock-connectors"],
      e2eDataDirectory: isolated,
      packagedE2e: true,
    })).toBe(false);
  });
});
