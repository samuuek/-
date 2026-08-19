import { test, expect, _electron as electron } from "@playwright/test";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { quitElectronApp } from "./electron-quit";

test.setTimeout(90_000);

test("cancels, retries, accepts caption/asr/metadata fixtures, and restores analysis history", async ({}, testInfo) => {
  const userDataPath = testInfo.outputPath("analysis-user-data");
  mkdirSync(userDataPath, { recursive: true });
  const launch = () => electron.launch({
    args: [".", "--mock-connectors", "--in-process-gpu", "--disable-gpu", "--no-sandbox"],
    env: { ...process.env, RADAR_E2E_DATA_DIR: userDataPath },
  });
  const search = async (page: Awaited<ReturnType<Awaited<ReturnType<typeof launch>>["firstWindow"]>>) => {
    await page.getByLabel("主题或 #话题").fill("职场成长");
    await page.getByRole("button", { name: "开始搜索" }).click();
    await expect(page.getByText(/^找到 24 条$/)).toBeVisible();
    await page.getByLabel("排序", { exact: true }).selectOption("publishedAt");
    await page.getByLabel("每页数量").selectOption("20");
  };
  const openByTitle = async (page: Awaited<ReturnType<Awaited<ReturnType<typeof launch>>["firstWindow"]>>, title: string) => {
    const card = page.getByRole("article").filter({ hasText: title }).first();
    await card.getByRole("button", { name: "拆解视频" }).click();
  };

  const app = await launch();
  try {
    const page = await app.firstWindow();
    await search(page);

    await openByTitle(page, "拒绝无效加班的三句话");
    await page.getByRole("button", { name: "开始拆解" }).click();
    await expect(page.getByRole("button", { name: "取消拆解" })).toBeVisible();
    await page.getByRole("button", { name: "取消拆解" }).click();
    await expect(page.getByText("拆解已取消")).toBeVisible();
    await page.getByRole("button", { name: "重新拆解" }).click();
    await expect(page.getByText("拆解已完成")).toBeVisible();
    await expect(page.getByText("页面字幕", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "返回搜索结果" }).click();
    await openByTitle(page, "工作汇报的高赞表达 2");
    await page.getByRole("checkbox", { name: "仅本次临时处理声音" }).check();
    await page.getByRole("button", { name: "开始拆解" }).click();
    await expect(page.getByText("拆解已完成")).toBeVisible();
    await expect(page.getByText("本地语音识别", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "返回搜索结果" }).click();
    await openByTitle(page, "工作汇报的高赞表达 3");
    await page.getByRole("button", { name: "开始拆解" }).click();
    await expect(page.getByText("拆解已完成")).toBeVisible();
    await expect(page.getByText("未获得完整脚本，以下为基础分析，请勿视为原视频逐字稿。")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("analysis-complete.png") });
  } finally { await quitElectronApp(app); }

  const leaseRoot = join(tmpdir(), "video-inspiration-radar-media-leases");
  expect(existsSync(leaseRoot) ? readdirSync(leaseRoot) : []).toEqual([]);

  const restarted = await launch();
  try {
    const page = await restarted.firstWindow();
    await expect(page.getByText(/^找到 (?!0 )\d+ 条$/)).toBeVisible();
    await page.getByLabel("排序", { exact: true }).selectOption("publishedAt");
    await page.getByLabel("每页数量").selectOption("20");
    await openByTitle(page, "拒绝无效加班的三句话");
    await expect(page.getByText("拆解已完成")).toBeVisible();
    await expect(page.getByText("页面字幕", { exact: true })).toBeVisible();
  } finally { await quitElectronApp(restarted); }
});
