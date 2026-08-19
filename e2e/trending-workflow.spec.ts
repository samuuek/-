import { expect, test, _electron as electron } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { quitElectronApp } from "./electron-quit";

test("discovers recent hot topics and videos and follows their safe actions", async ({}, testInfo) => {
  const userDataPath = testInfo.outputPath("trending-user-data");
  mkdirSync(userDataPath, { recursive: true });
  const app = await electron.launch({
    args: [".", "--mock-connectors", "--in-process-gpu", "--disable-gpu", "--no-sandbox"],
    env: { ...process.env, RADAR_E2E_DATA_DIR: userDataPath },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole("link", { name: "热门发现" }).click();
    await expect(page.getByRole("heading", { name: "近期热门灵感" })).toBeVisible();
    await page.getByRole("button", { name: "刷新热门" }).click();
    await expect(page.getByRole("article", { name: /热门话题第/ })).toHaveCount(5);
    await expect(page.getByRole("article", { name: /热门视频第/ })).toHaveCount(5);

    await page.getByLabel("显示数量").selectOption("10");
    await page.getByRole("button", { name: "刷新热门" }).click();
    await expect(page.getByRole("article", { name: /热门话题第/ })).toHaveCount(10);
    await expect(page.getByRole("article", { name: /热门视频第/ })).toHaveCount(10);

    const firstTopic = await page.getByRole("article", { name: /热门话题第 1 名/ }).getByRole("heading").textContent();
    await page.getByRole("article", { name: /热门话题第 1 名/ }).getByRole("button", { name: "搜索该话题" }).click();
    await expect(page.getByLabel("主题或 #话题")).toHaveValue(firstTopic ?? "");

    await page.getByRole("link", { name: "热门发现" }).click();
    await expect(page.getByRole("article", { name: /热门视频第/ })).toHaveCount(10);
    const windowsBefore = app.windows().length;
    await page.getByRole("article", { name: /热门视频第 1 名/ }).getByRole("link", { name: "打开原视频" }).click();
    await expect.poll(() => app.windows().length).toBe(windowsBefore);
    await expect(page.getByRole("heading", { name: "近期热门灵感" })).toBeVisible();

    await page.getByRole("article", { name: /热门视频第 1 名/ }).getByRole("button", { name: "拆解视频" }).click();
    await expect(page.getByRole("region", { name: "视频拆解" })).toBeVisible();
    await expect(page.getByRole("link", { name: "打开原视频" })).toHaveAttribute("href", /^https:\/\/(www\.)?(douyin\.com|xiaohongshu\.com)\//);
  } finally {
    await quitElectronApp(app);
  }
});
