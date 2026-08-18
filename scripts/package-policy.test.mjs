import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { assertReleasePackagePolicy } from "./package-policy.mjs";
import { parseCloudAccountProductionConfig } from "../electron/cloud/cloud-account-production-config";

const productionConfigEntry = "/dist/electron/cloud/cloud-account-production.json";
const validProductionConfig = readFileSync(
  path.join(process.cwd(), "electron", "cloud", "cloud-account-production.json"),
  "utf8",
);

function packageContents(overrides = new Map()) {
  return new Map([
    [productionConfigEntry, validProductionConfig],
    ["/dist/electron/main-production.js", "new DouyinConnector();"],
    ...overrides,
  ]);
}

function assertPackage(contents) {
  assertReleasePackagePolicy([...contents.keys()], (entry) => contents.get(entry) ?? "");
}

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

  it.each([
    ["mock implementation", "/dist/electron/cloud/mock-cloud-account-service.js", "export class Service {}"],
    ["fixed E2E identity", "/dist/electron/main-production.js", "user_e2e"],
    ["secret environment assignment", "/dist/electron/main-production.js", "CLERK_SECRET_KEY=not-a-real-secret"],
    ["secret JSON value", "/dist/electron/cloud/config.json", '{"CLERK_SECRET_KEY":"not-a-real-secret"}'],
    ["environment file", "/dist/electron/cloud/.env", "CLERK_SECRET_KEY=not-a-real-secret"],
    ["source map", "/dist/electron/cloud/client.js.map", "{}"],
    ["cloud test", "/dist/electron/cloud/cloud-account-service.test.js", ""],
    ["cloud spec", "/dist/electron/cloud/cloud-account-service.spec.js", ""],
    ["endpoint environment override", "/dist/electron/main-production.js", "process.env.CLOUD_ACCOUNT_API_URL"],
    ["endpoint command switch", "/dist/electron/main-production.js", "--cloud-account-api-url"],
  ])("rejects formal package %s", (_label, entry, text) => {
    const contents = packageContents(new Map([[entry, text]]));
    expect(() => assertPackage(contents)).toThrow();
  });

  it("requires the public production config entry", () => {
    const contents = packageContents();
    contents.delete(productionConfigEntry);
    expect(() => assertPackage(contents)).toThrow(/production config.*missing/i);
  });

  it("ships a production config that passes the strict loader", () => {
    const parsed = parseCloudAccountProductionConfig(JSON.parse(validProductionConfig));
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.redirectUri).toBe("video-inspiration-radar://oauth/callback");
    expect(() => assertPackage(packageContents())).not.toThrow();
  });

  it("accepts production entries without test runtime markers", () => {
    expect(() => assertPackage(packageContents(new Map([
      ["/dist/renderer/index.html", "<!doctype html>"],
    ])))).not.toThrow();
  });
});
