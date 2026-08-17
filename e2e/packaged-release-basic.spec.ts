import { expect, test, _electron as electron } from "@playwright/test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { quitElectronApp } from "./electron-quit";

test.setTimeout(60_000);

const executablePath = process.env.RADAR_PACKAGED_RELEASE_EXECUTABLE
  ?? path.resolve("release", "win-unpacked", "视频灵感雷达.exe");

test("@packaged-release starts the production runtime and ignores fixture switches", async ({}, testInfo) => {
  expect(existsSync(executablePath), `Release executable is missing: ${executablePath}`).toBe(true);
  const appDataRoot = testInfo.outputPath("release-app-data");
  const decoyDataRoot = testInfo.outputPath("packaged-user-data");
  mkdirSync(appDataRoot, { recursive: true });
  mkdirSync(decoyDataRoot, { recursive: true });
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${appDataRoot}`, "--mock-connectors", "--packaged-e2e", "--disable-gpu", "--no-sandbox"],
    env: {
      ...process.env,
      RADAR_E2E_DATA_DIR: decoyDataRoot,
      RADAR_PACKAGED_E2E: "1",
    },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "找到下一条内容灵感" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.radar.accounts.getStatus("douyin"))).toBe("logged-out");
    await expect.poll(() => page.evaluate(() => window.radar.accounts.getStatus("xiaohongshu"))).toBe("logged-out");
    await expect(page.getByLabel("平台登录状态")).toContainText("抖音 未登录");
    await expect(page.getByLabel("平台登录状态")).toContainText("小红书 未登录");
    await page.getByLabel("主题或 #话题").fill("攻击参数不应启用测试连接器");
    await expect(page.getByRole("button", { name: "开始搜索" })).toBeDisabled();
    expect(existsSync(path.join(appDataRoot, "video-inspiration-radar.sqlite"))).toBe(true);
    expect(existsSync(path.join(decoyDataRoot, "video-inspiration-radar.sqlite"))).toBe(false);
  } finally {
    await quitElectronApp(app);
  }
});
