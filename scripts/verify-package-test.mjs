import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { extractFile, listPackage } = require("@electron/asar");
const root = process.cwd();
const unpackedDirectory = path.join(root, "release-e2e", "win-unpacked");
const executable = path.join(unpackedDirectory, "视频灵感雷达-E2E-ONLY.exe");
const asarPath = path.join(unpackedDirectory, "resources", "app.asar");

for (const [filePath, label] of [[executable, "E2E-only executable"], [asarPath, "E2E-only asar"]]) {
  if (!existsSync(filePath) || !statSync(filePath).isFile() || statSync(filePath).size === 0) {
    throw new Error(`${label} is missing or empty`);
  }
}
const entryPaths = new Map(listPackage(asarPath).map((entry) => [entry.replaceAll("\\", "/"), entry]));
const entries = new Set(entryPaths.keys());
if (!entries.has("/dist/electron/main-bootstrap.js")) throw new Error("E2E-only package has no bootstrap entry");
if (!entries.has("/dist/electron/main.js")) throw new Error("E2E-only package has no test entry");
const main = extractFile(asarPath, entryPaths.get("/dist/electron/main.js").slice(1)).toString("utf8");
if (!/--mock-connectors|RADAR_PACKAGED_E2E/.test(main)) throw new Error("E2E-only package is not explicitly marked");
process.stdout.write(`${JSON.stringify({ status: "ok", channel: "e2e-only", executable: path.relative(root, executable) })}\n`);
