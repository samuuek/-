import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MINIAPP_ROOT = path.resolve(SCRIPT_DIRECTORY, "..", "miniapp");
const SOURCE_IDENTITY_BOUNDARY_RELATIVE_PATH = "cloudfunctions/api/index.ts";
const STAGED_CLIENT_ROOT_RELATIVE_PATH = "dist/miniprogram";
const STAGED_CLOUD_ROOT_RELATIVE_PATH = "dist/cloudfunctions/api";
const STAGED_CLOUD_ARTIFACT_RELATIVE_PATH = `${STAGED_CLOUD_ROOT_RELATIVE_PATH}/index.js`;
const IDENTITY_ASSIGNMENT = /const\s+openId\s*=\s*dependencies\.getWXContext\s*\(\s*\)\s*\.\s*OPENID\s*;/g;
const ALLOWED_HTTP_LITERALS = new Set([
  "http://json-schema.org/draft-07/schema#",
  "http://json-schema.org/draft-04/schema#"
]);

export function verifyConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Release configuration is invalid");
  }

  if (config.dataMode === "douyin-official" && config.approved !== true) {
    throw new Error("Official data mode requires recorded Douyin approval");
  }

  if (config.dataMode !== "fixture") {
    throw new Error("Release configuration must remain in fixture mode");
  }
}

export function verifyText(text, relativePath = "artifact") {
  const errors = [];
  const normalizedPath = relativePath.split(path.sep).join("/");
  const isClient = normalizedPath.startsWith(`${STAGED_CLIENT_ROOT_RELATIVE_PATH}/`) || normalizedPath === "client.js";
  const isIdentityBoundaryFile = normalizedPath === SOURCE_IDENTITY_BOUNDARY_RELATIVE_PATH || normalizedPath === STAGED_CLOUD_ARTIFACT_RELATIVE_PATH;

  if (/\b(?:playwright|puppeteer|selenium|browserless|cheerio|scrap(?:e|ing)|crawler)\b/i.test(text)) {
    errors.push("scraper or browser automation dependency");
  }

  if (/-----BEGIN(?: [A-Z]+)? PRIVATE KEY-----/i.test(text)) {
    errors.push("private key material");
  }

  if (/\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9_-]{8,}\b/i.test(text)) {
    errors.push("test key or live key material");
  }

  if (/\b(?:client[_-]?secret|access[_-]?token|refresh[_-]?token|api[_-]?key|private[_-]?key|password)\b\s*[:=]\s*["'`][^"'`\r\n]{4,}["'`]/i.test(text)) {
    errors.push("raw secret or token material");
  }

  if (/\bdataMode\b\s*[:=]\s*["']douyin-official["']/i.test(text)) {
    errors.push("unapproved live data mode");
  }

  if (/\bOPENID\b/i.test(text)) {
    if (!isIdentityBoundaryFile || !hasOnlySafeIdentityBoundary(text)) errors.push("raw OPENID outside the CloudBase identity boundary");
  } else if (isClient && /\bopenId\b/i.test(text)) {
    errors.push("raw OPENID outside the CloudBase identity boundary");
  }

  if (isClient && /\bwx\s*\.\s*cloud\s*\.\s*(?:database|callContainer|callOpenApi)\s*\(/i.test(text)) {
    errors.push("client direct database or privileged cloud access");
  }

  if (isClient && /\b(?:owner|user)\s*Id\b/i.test(text)) {
    errors.push("client owner identifier");
  }

  if (isClient && /synthetic-fixture/i.test(text)) {
    errors.push("test fixture outside the explicit fixture bundle");
  }

  for (const match of text.matchAll(/http:\/\/[^\s"'`<>)}\]]+/gi)) {
    const url = match[0];
    if (!url.startsWith("http://[") && !ALLOWED_HTTP_LITERALS.has(url)) {
      errors.push("non-HTTPS external URL");
      break;
    }
  }

  if (errors.length > 0) {
    throw new Error(`${normalizedPath}: ${errors.join("; ")}`);
  }
}

export async function scanReleaseArtifacts(miniappRoot = DEFAULT_MINIAPP_ROOT) {
  const errors = [];
  const clientRoot = path.join(miniappRoot, STAGED_CLIENT_ROOT_RELATIVE_PATH);
  const cloudRoot = path.join(miniappRoot, STAGED_CLOUD_ROOT_RELATIVE_PATH);
  const cloudArtifact = path.join(miniappRoot, STAGED_CLOUD_ARTIFACT_RELATIVE_PATH);
  const sourceIdentityBoundary = path.join(miniappRoot, SOURCE_IDENTITY_BOUNDARY_RELATIVE_PATH);

  for (const root of [clientRoot, cloudRoot]) {
    try {
      await stat(root);
    } catch {
      errors.push(`Missing staged upload directory: ${path.relative(miniappRoot, root)}`);
    }
  }

  try {
    await stat(cloudArtifact);
  } catch {
    errors.push(`Missing staged cloud artifact: ${STAGED_CLOUD_ARTIFACT_RELATIVE_PATH}`);
  }

  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }

  await validateProjectConfig(miniappRoot, errors);
  await validateRequiredClientArtifacts(clientRoot, errors);
  await validateRequiredCloudArtifacts(cloudRoot, errors);

  try {
    verifyText(await readFile(sourceIdentityBoundary, "utf8"), SOURCE_IDENTITY_BOUNDARY_RELATIVE_PATH);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "Could not verify the CloudBase identity boundary");
  }

  for (const filePath of await listArtifactFiles(clientRoot)) {
    await collectTextFailures(miniappRoot, filePath, errors);
  }

  for (const filePath of await listArtifactFiles(cloudRoot)) {
    await collectTextFailures(miniappRoot, filePath, errors);
  }

  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
}

function hasOnlySafeIdentityBoundary(text) {
  const assignments = [...text.matchAll(IDENTITY_ASSIGNMENT)];
  if (assignments.length !== 1 || (text.match(/\bOPENID\b/g) ?? []).length !== 1) return false;

  const remainingUses = text
    .slice(assignments[0].index)
    .replace(IDENTITY_ASSIGNMENT, "")
    .replace(/\btypeof\s+openId\b/g, "")
    .replace(/\bopenId\s*\.\s*length\b/g, "")
    .replace(/\bdependencies\s*\.\s*handle\s*\(\s*event\s*,\s*openId\s*\)/g, "");

  return !/\bopenId\b/i.test(remainingUses);
}

async function validateProjectConfig(miniappRoot, errors) {
  try {
    const config = JSON.parse(await readFile(path.join(miniappRoot, "project.config.json"), "utf8"));
    if (config.miniprogramRoot !== "dist/miniprogram/" || config.cloudfunctionRoot !== "dist/cloudfunctions/") {
      errors.push("project.config.json must point WeChat DevTools to the staged dist upload roots");
    }
  } catch {
    errors.push("project.config.json is required for staged upload verification");
  }
}

async function validateRequiredClientArtifacts(clientRoot, errors) {
  const appJsonPath = path.join(clientRoot, "app.json");
  const required = ["app.js", "app.json", "app.wxss"];
  try {
    const appConfig = JSON.parse(await readFile(appJsonPath, "utf8"));
    if (!Array.isArray(appConfig.pages) || appConfig.pages.length === 0) {
      errors.push("staged app.json must declare at least one page");
    } else {
      for (const page of appConfig.pages) required.push(...artifactTriplet(page));
    }
  } catch {
    errors.push("staged app.json must be valid JSON");
  }

  required.push(...artifactTriplet("components/video-card/video-card"));
  for (const relativePath of required) {
    try {
      await stat(path.join(clientRoot, relativePath));
    } catch {
      errors.push(`Missing required staged client artifact: ${relativePath}`);
    }
  }
}

async function validateRequiredCloudArtifacts(cloudRoot, errors) {
  for (const relativePath of ["index.js", "package.json", "package-lock.json"]) {
    try {
      await stat(path.join(cloudRoot, relativePath));
    } catch {
      errors.push(`Missing required staged cloud artifact: ${relativePath}`);
    }
  }
}

function artifactTriplet(route) {
  return ["js", "json", "wxml", "wxss"].map((extension) => `${route}.${extension}`);
}

async function listArtifactFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listArtifactFiles(fullPath)));
      continue;
    }
    files.push(fullPath);
  }
  return files;
}

async function collectTextFailures(miniappRoot, filePath, errors) {
  const relativePath = path.relative(miniappRoot, filePath).split(path.sep).join("/");
  const fileName = path.basename(filePath);

  if (/(?:^|\/)node_modules(?:\/|$)/.test(relativePath) || /(?:^|\/)(?:tests?|__tests__|fixtures?)(?:\/|$)|\.(?:test|spec)\.[^.]+$/i.test(relativePath)) {
    errors.push(`${relativePath}: forbidden source, test, fixture, or local dependency path in upload staging`);
    return;
  }

  if (fileName === ".env" || fileName.startsWith(".env.") || fileName.endsWith(".map") || /\.d?ts$/i.test(fileName)) {
    errors.push(`${relativePath}: forbidden deployable file`);
    return;
  }

  if (!/\.(?:js|json|wxml|wxss)$/i.test(fileName)) {
    errors.push(`${relativePath}: unrecognized file in upload staging`);
    return;
  }

  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    errors.push(`${relativePath}: could not read deployable artifact`);
    return;
  }

  if (/\.json$/i.test(fileName)) {
    try {
      const config = JSON.parse(text);
      if (config && typeof config === "object" && "dataMode" in config) verifyConfig(config);
    } catch (error) {
      errors.push(`${relativePath}: ${error instanceof Error ? error.message : "invalid configuration"}`);
    }
  }

  try {
    verifyText(text, relativePath);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : `${relativePath}: release scan failed`);
  }
}

async function main() {
  await scanReleaseArtifacts();
  process.stdout.write("Mini program release artifacts passed the fail-closed verification.\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Release verification failed"}\n`);
    process.exitCode = 1;
  });
}
