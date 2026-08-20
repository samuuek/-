import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { assertReleasePackagePolicy } from "./package-policy.mjs";

const require = createRequire(import.meta.url);
const { extractFile, listPackage } = require("@electron/asar");
const packageJson = require("../package.json");

function requireFile(filePath, label) {
  if (!existsSync(filePath) || !statSync(filePath).isFile() || statSync(filePath).size === 0) {
    throw new Error(`${label} is missing or empty: ${filePath}`);
  }
}

function quotePowerShellLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function verifyAuthenticode(filePath) {
  const command = `(Get-AuthenticodeSignature -LiteralPath ${quotePowerShellLiteral(filePath)}).Status`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0 || result.stdout.trim() !== "Valid") {
    throw new Error(`Release artifact does not have a valid Authenticode signature: ${path.basename(filePath)}`);
  }
}

const root = process.cwd();
const releaseDirectory = path.join(root, "release");
const unpackedDirectory = path.join(releaseDirectory, "win-unpacked");
const executable = path.join(unpackedDirectory, "视频灵感雷达.exe");
const installer = path.join(releaseDirectory, `视频灵感雷达-${packageJson.version}-x64-setup.exe`);
const asarPath = path.join(unpackedDirectory, "resources", "app.asar");
const nativeDatabaseModule = path.join(
  unpackedDirectory, "resources", "app.asar.unpacked", "node_modules", "better-sqlite3",
  "prebuilds", "win32-x64.node",
);

requireFile(executable, "Packaged executable");
requireFile(installer, "NSIS installer");
requireFile(asarPath, "Application asar");
requireFile(nativeDatabaseModule, "Unpacked native database module");

const asarEntryPaths = new Map(listPackage(asarPath).map((entry) => [entry.replaceAll("\\", "/"), entry]));
const asarEntries = new Set(asarEntryPaths.keys());
for (const requiredEntry of [
  "/dist/electron/main-production-bootstrap.js",
  "/dist/electron/main-production.js",
  "/dist/electron/main-runtime.js",
  "/dist/electron/preload.js",
  "/dist/electron/cloud/cloud-account-production.json",
  "/dist/electron/cloud/cloud-account-production-schema.cjs",
  "/dist/renderer/index.html",
  "/dist/electron/db/migrations/001-initial.sql",
  "/dist/electron/db/migrations/002-result-snapshots-and-outcomes.sql",
  "/dist/electron/db/migrations/003-search-job-recovery.sql",
  "/dist/electron/db/migrations/004-trending-discovery-snapshots.sql",
  "/dist/electron/db/migrations/005-trending-snapshot-format.sql",
  "/dist/electron/db/migrations/006-video-analyses.sql",
]) {
  if (!asarEntries.has(requiredEntry)) throw new Error(`Packaged application is missing ${requiredEntry}`);
}
assertReleasePackagePolicy(asarEntries, (entry) => extractFile(asarPath, asarEntryPaths.get(entry).slice(1)).toString("utf8"));

const releaseSigningRequired = process.env.RADAR_RELEASE_REQUIRE_SIGNING === "1";
if (releaseSigningRequired && !process.env.CSC_LINK) {
  throw new Error("Release signing is required but CSC_LINK is not configured");
}
if (releaseSigningRequired) {
  verifyAuthenticode(executable);
  verifyAuthenticode(installer);
}

process.stdout.write(`${JSON.stringify({
  status: "ok",
  architecture: "x64",
  executable: path.relative(root, executable),
  installer: path.relative(root, installer),
  signing: releaseSigningRequired ? "verified" : "not-required-for-local-build",
})}\n`);
