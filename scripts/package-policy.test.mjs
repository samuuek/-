import { describe, expect, it } from "vitest";

import { assertReleasePackagePolicy } from "./package-policy.mjs";

describe("assertReleasePackagePolicy", () => {
  it.each([
    "/dist/electron/runtime.test.js",
    "/dist/electron/runtime.spec.js",
    "/dist/tests/fixtures/export-records.js",
    "/node_modules/example/tests/helper.ts",
    "/dist/electron/main.js.map",
    "/dist/electron/mock-records.js",
    "/node_modules/scheduler/unstable_mock.js",
    "/node_modules/scheduler/cjs/scheduler-unstable_mock.development.js",
    "/node_modules/scheduler/cjs/scheduler-unstable_mock.production.js",
    "/node_modules/playwright-core/lib/tools/skills/playwright-cli/references/request-mocking.md",
  ])("rejects release development artifact %s", (entry) => {
    expect(() => assertReleasePackagePolicy([entry], () => "")).toThrow(/development artifact/i);
  });

  it.each(["--mock-connectors", "RADAR_PACKAGED_E2E", "MockConnector"])(
    "rejects compiled release code containing %s",
    (marker) => {
      expect(() => assertReleasePackagePolicy(["/dist/electron/main-production.js"], () => marker)).toThrow(/test runtime marker/i);
    },
  );

  it("accepts production entries without test runtime markers", () => {
    expect(() => assertReleasePackagePolicy(
      ["/dist/electron/main-production.js", "/dist/renderer/index.html"],
      () => "new DouyinConnector();",
    )).not.toThrow();
  });
});
