import { test, expect, _electron as electron } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

test("completes the mock acceptance workflow and restores persisted results", async ({}, testInfo) => {
  const userDataPath = testInfo.outputPath("user-data");
  mkdirSync(userDataPath, { recursive: true });
  const launch = () => electron.launch({
    args: [".", "--mock-connectors"],
    env: { ...process.env, RADAR_E2E_DATA_DIR: userDataPath },
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByLabel("主题或 #话题").fill("职场成长 #工作汇报");
    await page.getByLabel("最大粉丝数").fill("40000");
    await page.getByLabel("最小点赞数").fill("15000");
    await page.getByLabel("最小赞粉比").fill("40");
    await page.getByLabel("发布时间", { exact: true }).selectOption("30");
    await page.getByLabel("单平台上限").fill("12");
    await page.getByRole("button", { name: "开始搜索" }).click();
    await expect(page.getByText(/^找到 24 条$/)).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(10);
    await page.getByLabel("排序", { exact: true }).selectOption("publishedAt");
    await page.getByRole("checkbox", { name: /选择视频/ }).first().check();
    await expect(page.getByText("已选择 1 条")).toBeVisible();
    await page.getByLabel("每页数量").selectOption("20");
    await expect(page.getByRole("article")).toHaveCount(20);
    await page.getByRole("button", { name: "下一页" }).click();
    await expect(page.getByRole("article")).toHaveCount(4);

    await page.getByLabel("主题或 #话题").fill("第二次搜索 #取消验证");
    await page.getByRole("button", { name: "开始搜索" }).click();
    await expect.poll(async () => {
      const text = await page.getByRole("status").textContent();
      return Number(text?.match(/已读取 (\d+) 条/)?.[1] ?? 0);
    }).toBeGreaterThanOrEqual(10);
    await page.getByRole("button", { name: "取消搜索" }).click();
    await expect(page.getByRole("status")).toHaveText("搜索已取消，已保留当前结果");
  } finally {
    await app.close();
  }

  const database = new Database(join(userDataPath, "video-inspiration-radar.sqlite"), { readonly: true });
  try {
    expect(database.prepare("SELECT COUNT(*) AS count FROM search_jobs").get()).toEqual({ count: 2 });
    expect(database.prepare("SELECT status FROM search_jobs ORDER BY created_at, rowid").all()).toEqual([
      { status: "completed" },
      { status: "cancelled" },
    ]);
    const matched = database.prepare("SELECT COUNT(*) AS count FROM search_job_results WHERE matched = 1").get() as { count: number };
    expect(matched.count).toBeGreaterThanOrEqual(34);
  } finally {
    database.close();
  }

  const restarted = await launch();
  try {
    const page = await restarted.firstWindow();
    await expect(page.getByText(/^找到 (?!0 )\d+ 条$/)).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(10);
  } finally {
    await restarted.close();
  }
});
