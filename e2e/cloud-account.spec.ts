import { expect, test, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { quitElectronApp } from "./electron-quit";

test.setTimeout(90_000);

const callbackUrl = "video-inspiration-radar://oauth/callback?code=e2e-code&state=e2e-state";

async function openSettings(page: Page): Promise<void> {
  await page.getByRole("link", { name: "平台与模型设置" }).click();
  await expect(page.getByRole("heading", { name: "软件账号" })).toBeVisible();
}

async function routeSecondInstance(app: ElectronApplication, argv: readonly string[]): Promise<void> {
  await app.evaluate(({ app }, nextArgv) => {
    app.emit("second-instance", {} as Electron.Event, nextArgv as string[], process.cwd(), {});
  }, [...argv]);
}

test("cloud account completes callback, restart, offline, expiry, and logout without changing platform accounts", async ({}, testInfo) => {
  const userDataPath = testInfo.outputPath("cloud-account-user-data");
  const stateFilePath = path.join(userDataPath, "cloud-account-e2e-state.json");
  mkdirSync(userDataPath, { recursive: true });
  const launch = () => electron.launch({
    args: [".", "--mock-connectors", "--in-process-gpu", "--disable-gpu", "--no-sandbox"],
    env: { ...process.env, RADAR_E2E_DATA_DIR: userDataPath },
  });

  const first = await launch();
  try {
    const page = await first.firstWindow();
    await openSettings(page);
    const softwareAccount = page.locator(".software-account");
    const platformAccounts = page.locator(".platform-accounts");
    const platformStatuses = await platformAccounts.textContent();
    await expect(softwareAccount.getByRole("status")).toHaveText("尚未登录");

    await page.getByRole("button", { name: "登录视频灵感雷达" }).click();
    await expect(softwareAccount.getByRole("status")).toHaveText("请在浏览器完成登录");

    await routeSecondInstance(first, ["electron", ".", "--cloud-account-client-id=attacker"]);
    await expect(softwareAccount.getByRole("status")).toHaveText("请在浏览器完成登录");
    await expect(platformAccounts).toHaveText(platformStatuses ?? "");

    await routeSecondInstance(first, ["electron", ".", callbackUrl]);
    await expect(softwareAccount.getByRole("status")).toHaveText("已登录");
    await expect(page.getByRole("heading", { name: "测试用户" })).toBeVisible();
    await expect(page.getByText("t***@example.com", { exact: true })).toBeVisible();
    await expect(page.getByText("免费版", { exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/e2e-code|e2e-state|access[_ -]?token|refresh[_ -]?token/i);

    await page.getByRole("link", { name: "主题搜索" }).click();
    await expect(page.getByRole("heading", { name: "找到下一条内容灵感" })).toBeVisible();
    await openSettings(page);
    await expect(page.locator(".software-account").getByRole("status")).toHaveText("已登录");
    await expect(page.locator(".platform-accounts")).toHaveText(platformStatuses ?? "");

    await routeSecondInstance(first, ["electron", ".", callbackUrl]);
    await expect(page.locator(".software-account").getByRole("status")).toHaveText("已登录");
    await expect(page.locator(".platform-accounts")).toHaveText(platformStatuses ?? "");
  } finally {
    await quitElectronApp(first);
  }

  expect(existsSync(stateFilePath)).toBe(true);
  expect(readFileSync(stateFilePath, "utf8")).toBe('{"schemaVersion":1,"authenticated":true}');

  const restarted = await launch();
  try {
    const page = await restarted.firstWindow();
    await openSettings(page);
    const softwareAccount = page.locator(".software-account");
    await expect(softwareAccount.getByRole("status")).toHaveText("离线（上次同步）");
    await expect(page.getByRole("heading", { name: "测试用户" })).toBeVisible();

    await page.getByRole("button", { name: "刷新软件账号" }).click();
    await expect(softwareAccount.getByRole("status")).toHaveText("已登录");
    await page.getByRole("button", { name: "刷新软件账号" }).click();
    await expect(softwareAccount.getByRole("status")).toHaveText("登录已过期，请重新登录");
    expect(existsSync(stateFilePath)).toBe(false);

    await softwareAccount.getByRole("button", { name: "重新登录", exact: true }).click();
    await expect(softwareAccount.getByRole("status")).toHaveText("请在浏览器完成登录");
    await routeSecondInstance(restarted, ["electron", ".", callbackUrl]);
    await expect(softwareAccount.getByRole("status")).toHaveText("已登录");

    await page.getByRole("button", { name: "退出软件账号" }).click();
    await expect(softwareAccount.getByRole("status")).toHaveText("尚未登录");
    expect(existsSync(stateFilePath)).toBe(false);
  } finally {
    await quitElectronApp(restarted);
  }

  const signedOutRestart = await launch();
  try {
    const page = await signedOutRestart.firstWindow();
    await openSettings(page);
    await expect(page.locator(".software-account").getByRole("status")).toHaveText("尚未登录");
  } finally {
    await quitElectronApp(signedOutRestart);
  }
});
