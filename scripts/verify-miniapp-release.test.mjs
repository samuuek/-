import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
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
    await mkdir(path.join(root, "miniprogram"), { recursive: true });
    await mkdir(path.join(root, "cloudfunctions", "api"), { recursive: true });
    await writeFile(path.join(root, "miniprogram", "app.js"), "App({})");
    await writeFile(path.join(root, "cloudfunctions", "api", "index.js"), "exports.main = () => ({})");
    await writeFile(path.join(root, "cloudfunctions", "api", ".env"), "PEPPER=not-allowed");
    await writeFile(
      path.join(root, "cloudfunctions", "api", "runtime.json"),
      JSON.stringify({ dataMode: "douyin-official", approved: false })
    );

    await assert.rejects(() => scanReleaseArtifacts(root), /\.env|approval/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("allows the one CloudBase identity-boundary OPENID read but rejects all other raw OPENID", () => {
  assert.doesNotThrow(() =>
    verifyText("const openid = cloud.getWXContext().OPENID;", "cloudfunctions/api/index.js")
  );
  assert.throws(() => verifyText("logger.info({ OPENID: 'raw' })", "cloudfunctions/api/index.js"), /openid/i);
  assert.throws(() => verifyText("const openid = context.OPENID;", "client.js"), /openid/i);
});
