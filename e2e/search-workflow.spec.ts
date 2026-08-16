import { test, expect, _electron as electron } from "@playwright/test";
import { mkdirSync } from "node:fs";

test("searches mock data and paginates cards", async ({}, testInfo) => {
  const userDataPath = testInfo.outputPath("user-data");
  mkdirSync(userDataPath, { recursive: true });
  const app = await electron.launch({
    args: [".", "--mock-connectors"],
    env: { ...process.env, RADAR_E2E_DATA_DIR: userDataPath },
  });
  try {
    const page = await app.firstWindow();
    await page.getByLabel("主题或 #话题").fill("职场成长 #工作汇报");
    await page.getByRole("button", { name: "开始搜索" }).click();
    await expect(page.getByText(/^找到 \d+ 条$/)).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(10);
  } finally {
    await app.close();
  }
});
