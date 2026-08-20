import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import * as releaseVerifier from "./verify-miniapp-release.mjs";

const { scanReleaseArtifacts, verifyConfig, verifyText } = releaseVerifier;

test("rejects a raw client secret in a deployable artifact", () => {
  assert.throws(
    () => verifyText("const client_secret = 'client_secret_value'", "client.js"),
    /secret/i
  );
});

test("rejects browser automation imports in a deployable artifact", () => {
  assert.throws(() => verifyText("require('playwright')", "client.js"), /scraper/i);
});

test("rejects a live data mode that lacks official approval", () => {
  assert.throws(() => verifyConfig({ dataMode: "douyin-official", approved: false }), /approval/i);
  assert.doesNotThrow(() => verifyConfig({ dataMode: "fixture", approved: false }));
});

test("fails closed for forbidden deployable files and invalid runtime config", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "miniapp-release-"));
  try {
    await mkdir(path.join(root, "dist", "miniprogram"), { recursive: true });
    await mkdir(path.join(root, "dist", "cloudfunctions", "api"), { recursive: true });
    await mkdir(path.join(root, "cloudfunctions", "api"), { recursive: true });
    await writeFile(path.join(root, "dist", "miniprogram", "app.js"), "App({})");
    await writeFile(path.join(root, "dist", "miniprogram", "app.json"), JSON.stringify({ pages: [] }));
    await writeFile(path.join(root, "dist", "miniprogram", "app.wxss"), "");
    await writeFile(path.join(root, "dist", "cloudfunctions", "api", "index.js"), "exports.main = () => ({})");
    await writeFile(path.join(root, "dist", "cloudfunctions", "api", "package.json"), "{}");
    await writeFile(path.join(root, "dist", "cloudfunctions", "api", "package-lock.json"), "{}");
    await writeFile(path.join(root, "cloudfunctions", "api", "index.ts"), "const openId = dependencies.getWXContext().OPENID; if (typeof openId !== 'string' || openId.length === 0) return {}; return await dependencies.handle(event, openId);");
    await writeFile(path.join(root, "dist", "cloudfunctions", "api", ".env"), "PEPPER=not-allowed");
    await writeFile(
      path.join(root, "dist", "cloudfunctions", "api", "runtime.json"),
      JSON.stringify({ dataMode: "douyin-official", approved: false })
    );

    await assert.rejects(() => scanReleaseArtifacts(root), /\.env|approval/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("allows the one CloudBase identity-boundary OPENID read but rejects all other raw OPENID", () => {
  assert.doesNotThrow(() =>
    verifyText("const openId = dependencies.getWXContext().OPENID; if (typeof openId !== 'string' || openId.length === 0) return {}; return await dependencies.handle(event, openId);", "cloudfunctions/api/index.ts")
  );
  assert.throws(() => verifyText("logger.info({ OPENID: 'raw' })", "dist/cloudfunctions/api/index.js"), /openid/i);
  assert.throws(() => verifyText("const openid = context.OPENID;", "client.js"), /openid/i);
});

test("rejects an OPENID identity-boundary read when it is returned, logged, saved, duplicated, or placed elsewhere", () => {
  const exactPath = "cloudfunctions/api/index.ts";
  assert.throws(
    () => verifyText("const openId = cloud.getWXContext().OPENID; return openId;", exactPath),
    /openid/i
  );
  assert.throws(
    () => verifyText("const openId = cloud.getWXContext().OPENID; logger.info({ openId });", exactPath),
    /openid/i
  );
  assert.throws(
    () => verifyText("const openId = dependencies.getWXContext().OPENID; repository.save({ openId });", exactPath),
    /openid/i
  );
  assert.throws(
    () => verifyText("const one = dependencies.getWXContext().OPENID; const two = dependencies.getWXContext().OPENID;", exactPath),
    /openid/i
  );
  assert.throws(
    () => verifyText("const openId = dependencies.getWXContext().OPENID;", "cloudfunctions/api/dist/index.js"), /openid/i);
});

test("rejects the former 3.65 MB client tree with release headroom below the platform ceiling", () => {
  assert.equal(typeof releaseVerifier.verifyClientPackageBytes, "function");
  assert.throws(
    () => releaseVerifier.verifyClientPackageBytes(3_650_000),
    /1,?800,?000|package size|client package/i
  );
  assert.doesNotThrow(() => releaseVerifier.verifyClientPackageBytes(1_799_999));
});

test("rejects utility-only client bundles and multiple framework registrations", () => {
  assert.equal(typeof releaseVerifier.verifyClientJavaScriptArtifact, "function");
  assert.throws(
    () => releaseVerifier.verifyClientJavaScriptArtifact(
      "globalThis.utility = true;",
      "dist/miniprogram/services/cloud-api.js"
    ),
    /registration entry|orphan|utility/i
  );
  assert.throws(
    () => releaseVerifier.verifyClientJavaScriptArtifact(
      "Page({}); Component({});",
      "dist/miniprogram/pages/search/search.js"
    ),
    /Page|Component|registration/i
  );
});

test("requires client cloud initialization to use the AppID default environment", () => {
  assert.equal(typeof releaseVerifier.verifyClientJavaScriptArtifact, "function");
  assert.throws(
    () => releaseVerifier.verifyClientJavaScriptArtifact(
      "App({onLaunch(){wx.cloud.init({env:'invented-environment',traceUser:true})}});",
      "dist/miniprogram/app.js"
    ),
    /default environment|env/i
  );
  assert.doesNotThrow(() => releaseVerifier.verifyClientJavaScriptArtifact(
    "App({onLaunch(){wx.cloud.init({traceUser:true})}});",
    "dist/miniprogram/app.js"
  ));
});

test("builds deterministic pre-upload staging roots without source TypeScript or local dependencies", async () => {
  const { buildUploadArtifacts } = await import("./build-miniapp-upload-artifacts.mjs");
  const miniappRoot = path.resolve(import.meta.dirname, "..", "miniapp");

  await buildUploadArtifacts(miniappRoot);
  const firstCloudBundle = await readFile(path.join(miniappRoot, "dist/cloudfunctions/api/index.js"), "utf8");
  await buildUploadArtifacts(miniappRoot);
  const secondCloudBundle = await readFile(path.join(miniappRoot, "dist/cloudfunctions/api/index.js"), "utf8");
  assert.equal(secondCloudBundle, firstCloudBundle);

  for (const relativePath of [
    "dist/miniprogram/app.js",
    "dist/miniprogram/app.json",
    "dist/miniprogram/app.wxss",
    "dist/miniprogram/pages/search/search.js",
    "dist/miniprogram/pages/search/search.wxml",
    "dist/miniprogram/pages/search/search.wxss",
    "dist/miniprogram/components/video-card/video-card.js",
    "dist/cloudfunctions/api/index.js",
    "dist/cloudfunctions/api/package.json",
    "dist/cloudfunctions/api/package-lock.json"
  ]) {
    await assert.doesNotReject(() => stat(path.join(miniappRoot, relativePath)));
  }

  await assert.rejects(() => stat(path.join(miniappRoot, "dist/miniprogram/pages/search/search.ts")));
  await assert.rejects(() => stat(path.join(miniappRoot, "dist/miniprogram/services/cloud-api.js")));
  await assert.rejects(() => stat(path.join(miniappRoot, "dist/miniprogram/state/session.js")));
  await assert.rejects(() => stat(path.join(miniappRoot, "dist/cloudfunctions/api/node_modules")));

  const clientFiles = await listFiles(path.join(miniappRoot, "dist/miniprogram"));
  const totalClientBytes = (await Promise.all(clientFiles.map(async (filePath) => (await stat(filePath)).size)))
    .reduce((total, size) => total + size, 0);
  assert.ok(totalClientBytes <= 1_800_000, `client package is ${totalClientBytes} bytes`);

  for (const relativePath of [
    "app.js",
    "pages/access/access.js",
    "pages/search/search.js",
    "pages/favorites/favorites.js",
    "pages/settings/settings.js",
    "components/video-card/video-card.js"
  ]) {
    const source = await readFile(path.join(miniappRoot, "dist/miniprogram", relativePath), "utf8");
    assert.doesNotThrow(() => releaseVerifier.verifyClientJavaScriptArtifact(
      source,
      `dist/miniprogram/${relativePath}`
    ));
  }
  await assert.doesNotReject(() => scanReleaseArtifacts(miniappRoot));
});

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(fullPath)));
    else files.push(fullPath);
  }
  return files;
}
