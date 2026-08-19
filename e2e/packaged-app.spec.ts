import { expect, test, _electron as electron } from "@playwright/test";
import Database from "better-sqlite3";
import ExcelJS from "exceljs";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

import { quitElectronApp } from "./electron-quit";

test.setTimeout(120_000);

const executablePath = process.env.RADAR_PACKAGED_EXECUTABLE
  ?? path.resolve("release-e2e", "win-unpacked", "视频灵感雷达-E2E-ONLY.exe");

test("@packaged app persists mock workflows and writes a reloadable workbook", async ({}, testInfo) => {
  expect(existsSync(executablePath), `Packaged executable is missing: ${executablePath}`).toBe(true);
  const userDataPath = testInfo.outputPath("packaged-user-data");
  mkdirSync(userDataPath, { recursive: true });
  const launch = () => electron.launch({
    executablePath,
    args: ["--mock-connectors", "--packaged-e2e", "--in-process-gpu", "--disable-gpu", "--no-sandbox"],
    env: {
      ...process.env,
      RADAR_E2E_DATA_DIR: userDataPath,
      RADAR_PACKAGED_E2E: "1",
    },
  });

  const app = await launch();
  let exportedFilename = "";
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole("heading", { name: "找到下一条内容灵感" })).toBeVisible();
    await page.getByLabel("主题或 #话题").fill("职场成长 #工作汇报");
    await page.getByRole("button", { name: "开始搜索" }).click();
    await expect(page.getByText(/^找到 24 条$/)).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(10);

    await page.getByLabel("排序", { exact: true }).selectOption("publishedAt");
    await page.getByLabel("每页数量").selectOption("20");
    const analysisCard = page.getByRole("article").filter({ hasText: "拒绝无效加班的三句话" }).first();
    await analysisCard.getByRole("button", { name: "拆解视频" }).click();
    await page.getByRole("button", { name: "开始拆解" }).click();
    await expect(page.getByText("拆解已完成")).toBeVisible();
    await expect(page.getByText("页面字幕", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "返回搜索结果" }).click();
    await page.getByRole("button", { name: "导出结果" }).click();
    await expect(page.getByText("24 条搜索结果")).toBeVisible();
    await page.getByRole("button", { name: "保存 Excel" }).click();
    await expect(page.getByText("已保存 24 条结果")).toBeVisible();
    await expect.poll(() => readdirSync(userDataPath).find((name) => name.endsWith(".xlsx"))).not.toBeUndefined();
    exportedFilename = readdirSync(userDataPath).find((name) => name.endsWith(".xlsx"))!;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path.join(userDataPath, exportedFilename));
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      "搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频",
    ]);
    expect(workbook.getWorksheet("搜索结果")?.rowCount).toBe(25);
    expect(workbook.getWorksheet("视频拆解")?.rowCount).toBe(2);
  } finally {
    await quitElectronApp(app);
  }

  const databasePath = path.join(userDataPath, "video-inspiration-radar.sqlite");
  const database = new Database(databasePath, { readonly: true });
  try {
    expect(database.prepare("SELECT COUNT(*) AS count FROM search_jobs").get()).toEqual({ count: 1 });
    expect(database.prepare("SELECT COUNT(*) AS count FROM analyses").get()).toEqual({ count: 1 });
    expect(database.prepare("SELECT COUNT(*) AS count FROM exports").get()).toEqual({ count: 1 });
  } finally {
    database.close();
  }

  const restarted = await launch();
  try {
    const page = await restarted.firstWindow();
    await expect(page.getByText(/^找到 24 条$/)).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(10);
    await page.getByRole("link", { name: "导出记录" }).click();
    await expect(page.getByText(exportedFilename, { exact: false })).toBeVisible();
  } finally {
    await quitElectronApp(restarted);
  }
});
