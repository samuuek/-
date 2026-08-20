import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MINIAPP_ROOT = path.resolve(SCRIPT_DIRECTORY, "..", "miniapp");
const CLOUD_ARTIFACT_RELATIVE_PATH = path.join("cloudfunctions", "api", "index.js");
const IDENTITY_BOUNDARY = /(?:\w+\.)?getWXContext\s*\(\s*\)\s*\.\s*OPENID/g;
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
  const isClient = normalizedPath.startsWith("miniprogram/") || normalizedPath === "client.js";
  const isCloudArtifact = normalizedPath === "cloudfunctions/api/index.js";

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

  const remainingOpenId = text.replace(IDENTITY_BOUNDARY, "");
  if (/\bOPENID\b/.test(remainingOpenId) || (isClient && /\bopenId\b/i.test(text))) {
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

  if (!isCloudArtifact && /(?:^|\/)cloudfunctions\/api\/index\.js$/.test(normalizedPath)) {
    errors.push("unexpected CloudBase artifact location");
  }

  if (errors.length > 0) {
    throw new Error(`${normalizedPath}: ${errors.join("; ")}`);
  }
}

export async function scanReleaseArtifacts(miniappRoot = DEFAULT_MINIAPP_ROOT) {
  const errors = [];
  const clientRoot = path.join(miniappRoot, "miniprogram");
  const cloudRoot = path.join(miniappRoot, "cloudfunctions", "api");
  const cloudArtifact = path.join(miniappRoot, CLOUD_ARTIFACT_RELATIVE_PATH);

  for (const root of [clientRoot, cloudRoot]) {
    try {
      await stat(root);
    } catch {
      errors.push(`Missing deployable artifact directory: ${path.relative(miniappRoot, root)}`);
    }
  }

  try {
    await stat(cloudArtifact);
  } catch {
    errors.push(`Missing built cloud artifact: ${CLOUD_ARTIFACT_RELATIVE_PATH.split(path.sep).join("/")}`);
  }

  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }

  for (const filePath of await listArtifactFiles(clientRoot, { excludeTests: true })) {
    await collectTextFailures(miniappRoot, filePath, errors);
  }

  for (const filePath of await listArtifactFiles(cloudRoot, { excludeTests: true, excludeNodeModules: true })) {
    await collectTextFailures(miniappRoot, filePath, errors);
  }

  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
}

async function listArtifactFiles(directory, options) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (options.excludeNodeModules && entry.name === "node_modules") continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listArtifactFiles(fullPath, options)));
      continue;
    }
    if (options.excludeTests && /\.(?:test|spec)\.[^.]+$/i.test(entry.name)) continue;
    files.push(fullPath);
  }
  return files;
}

async function collectTextFailures(miniappRoot, filePath, errors) {
  const relativePath = path.relative(miniappRoot, filePath).split(path.sep).join("/");
  const fileName = path.basename(filePath);

  if (fileName === ".env" || fileName.startsWith(".env.") || fileName.endsWith(".map")) {
    errors.push(`${relativePath}: forbidden deployable file`);
    return;
  }

  if (!/\.(?:js|ts|json|wxml|wxss)$/i.test(fileName)) return;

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
