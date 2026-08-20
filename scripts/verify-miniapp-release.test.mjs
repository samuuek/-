import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { scanReleaseArtifacts, verifyConfig, verifyText } from "./verify-miniapp-release.mjs";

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
  await assert.rejects(() => stat(path.join(miniappRoot, "dist/cloudfunctions/api/node_modules")));
  await assert.doesNotReject(() => scanReleaseArtifacts(miniappRoot));
});
