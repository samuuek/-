import { expect, test, _electron as electron } from "@playwright/test";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

import { quitElectronApp } from "./electron-quit";

test.setTimeout(60_000);

const executablePath = process.env.RADAR_PACKAGED_RELEASE_EXECUTABLE
  ?? path.resolve("release", "win-unpacked", "视频灵感雷达.exe");

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

test("@packaged-release starts the production runtime and ignores fixture switches", async ({}, testInfo) => {
  expect(existsSync(executablePath), `Release executable is missing: ${executablePath}`).toBe(true);
  const appDataRoot = testInfo.outputPath("release-app-data");
  const decoyDataRoot = testInfo.outputPath("packaged-user-data");
  mkdirSync(appDataRoot, { recursive: true });
  mkdirSync(decoyDataRoot, { recursive: true });
  const app = await electron.launch({
    executablePath,
    args: [
      `--user-data-dir=${appDataRoot}`,
      "--mock-connectors",
      "--packaged-e2e",
      "--cloud-account-mock",
      "--cloud-account-profile=user_e2e",
      "--cloud-account-token-file=decoy-token.bin",
      "--cloud-account-api=https://attacker.invalid",
      "--disable-gpu",
      "--no-sandbox",
    ],
    env: {
      ...process.env,
      RADAR_E2E_DATA_DIR: decoyDataRoot,
      RADAR_PACKAGED_E2E: "1",
      RADAR_E2E_CLOUD_ACCOUNT_STATE: "authenticated",
      CLOUD_ACCOUNT_API: "https://attacker.invalid",
      CLOUD_ACCOUNT_ISSUER: "https://attacker.invalid",
      CLOUD_ACCOUNT_CLIENT_ID: "attacker-client",
      CLOUD_ACCOUNT_TOKEN_FILE: path.join(decoyDataRoot, "cloud-account.bin"),
      CLOUD_ACCOUNT_PROFILE_FILE: path.join(decoyDataRoot, "cloud-account-profile.json"),
    },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "找到下一条内容灵感" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.radar.accounts.getStatus("douyin"))).toBe("logged-out");
    await expect.poll(() => page.evaluate(() => window.radar.accounts.getStatus("xiaohongshu"))).toBe("logged-out");
    await expect(page.getByLabel("平台登录状态")).toContainText("抖音 未登录");
    await expect(page.getByLabel("平台登录状态")).toContainText("小红书 未登录");
    await page.getByRole("link", { name: "平台与模型设置" }).click();
    await expect(page.locator(".software-account").getByRole("status")).toHaveText("尚未登录");
    await expect(page.locator(".software-account")).not.toContainText(/测试用户|t\*\*\*@example\.com|user_e2e|token/i);
    await expect(page.locator(".platform-accounts")).toContainText("抖音 未登录");
    await expect(page.locator(".platform-accounts")).toContainText("小红书 未登录");
    await page.getByRole("link", { name: "主题搜索" }).click();
    await page.getByLabel("主题或 #话题").fill("攻击参数不应启用测试连接器");
    await expect(page.getByRole("button", { name: "开始搜索" })).toBeDisabled();
    expect(existsSync(path.join(appDataRoot, "video-inspiration-radar.sqlite"))).toBe(true);
    expect(existsSync(path.join(appDataRoot, "cloud-account.bin"))).toBe(false);
    expect(existsSync(path.join(decoyDataRoot, "video-inspiration-radar.sqlite"))).toBe(false);
    expect(filesUnder(decoyDataRoot)).toEqual([]);
  } finally {
    await quitElectronApp(app);
  }
});
