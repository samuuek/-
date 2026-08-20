import { cp, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const MINIAPP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function buildUploadArtifacts(miniappRoot = MINIAPP_ROOT) {
  const sourceClientRoot = path.join(miniappRoot, "miniprogram");
  const sourceCloudRoot = path.join(miniappRoot, "cloudfunctions", "api");
  const stagingRoot = path.join(miniappRoot, "dist");
  const stagingClientRoot = path.join(stagingRoot, "miniprogram");
  const stagingCloudRoot = path.join(stagingRoot, "cloudfunctions", "api");

  await rm(stagingRoot, { recursive: true, force: true });
  await mkdir(stagingClientRoot, { recursive: true });
  await mkdir(stagingCloudRoot, { recursive: true });

  const clientEntries = await listClientTypeScriptEntries(sourceClientRoot);
  await build({
    entryPoints: clientEntries,
    outdir: stagingClientRoot,
    outbase: sourceClientRoot,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2017",
    minify: true,
    sourcemap: false,
    logLevel: "silent"
  });

  await copyClientStaticFiles(sourceClientRoot, stagingClientRoot);
  await build({
    entryPoints: [path.join(sourceCloudRoot, "index.ts")],
    outfile: path.join(stagingCloudRoot, "index.js"),
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node18",
    external: ["wx-server-sdk"],
    minify: true,
    sourcemap: false,
    logLevel: "silent"
  });
  await cp(path.join(sourceCloudRoot, "package.json"), path.join(stagingCloudRoot, "package.json"));
  await cp(path.join(sourceCloudRoot, "package-lock.json"), path.join(stagingCloudRoot, "package-lock.json"));
}

async function listClientTypeScriptEntries(directory, rootDirectory = directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listClientTypeScriptEntries(fullPath, rootDirectory)));
      continue;
    }
    const relativePath = path.relative(rootDirectory, fullPath);
    const normalizedPath = relativePath.split(path.sep).join("/");
    if (
      normalizedPath === "app.ts" ||
      /^(?:pages|components)\/([^/]+)\/\1\.ts$/.test(normalizedPath)
    ) {
      files.push(fullPath);
    }
  }
  return files;
}

async function copyClientStaticFiles(sourceDirectory, destinationDirectory) {
  const entries = await readdir(sourceDirectory, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = path.join(sourceDirectory, entry.name);
    const destinationPath = path.join(destinationDirectory, entry.name);
    if (entry.isDirectory()) {
      await copyClientStaticFiles(sourcePath, destinationPath);
      continue;
    }
    if (/\.(?:json|wxml|wxss)$/i.test(entry.name)) {
      await mkdir(path.dirname(destinationPath), { recursive: true });
      await cp(sourcePath, destinationPath);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildUploadArtifacts().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Failed to build mini program upload artifacts"}\n`);
    process.exitCode = 1;
  });
}
