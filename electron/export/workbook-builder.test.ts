import ExcelJS from "exceljs";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { exportFixture } from "../../tests/fixtures/export-records";
import { buildWorkbook } from "./workbook-builder";

const SHEETS = ["搜索结果", "视频拆解", "搜索条件", "热门话题", "热门视频"];
const RESULT_HEADERS = ["主题", "话题", "平台", "标题", "作者", "作者主页", "发布时间", "类型", "粉丝", "点赞", "评论", "收藏", "分享", "赞粉比", "评论赞比", "原视频", "匹配类型", "采集时间", "数据完整度"];
const ANALYSIS_HEADERS = ["视频标识", "标题", "摘要", "受众", "钩子", "内容结构", "识别文本", "脚本", "情绪", "痛点", "利益点", "行动引导", "爆点因素", "可复用公式", "分析完整度", "模型", "生成时间"];
const CONDITION_HEADERS = ["搜索词", "话题", "平台", "最大粉丝数", "最小点赞数", "最小赞粉比", "日期范围", "单平台上限", "导出范围", "结果数量", "导出时间"];
const TOPIC_HEADERS = ["排名", "话题", "范围", "平台", "时间窗口", "相关视频数", "总互动量", "趋势", "热度分数", "数据完整度", "采集时间"];
const VIDEO_HEADERS = ["排名", "视频标题", "作者", "平台", "发布时间", "粉丝", "点赞", "评论", "赞粉比", "热度分数", "原视频", "数据完整度", "采集时间"];

const temporaryDirectories: string[] = [];
afterEach(async () => { await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

function headers(sheet: ExcelJS.Worksheet): unknown[] {
  return (sheet.getRow(1).values as ExcelJS.CellValue[]).slice(1);
}

describe("buildWorkbook", () => {
  it("creates the five sheets with exact Chinese column order and usable table controls", async () => {
    const workbook = await buildWorkbook(exportFixture);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(SHEETS);
    expect(headers(workbook.getWorksheet("搜索结果")!)).toEqual(RESULT_HEADERS);
    expect(headers(workbook.getWorksheet("视频拆解")!)).toEqual(ANALYSIS_HEADERS);
    expect(headers(workbook.getWorksheet("搜索条件")!)).toEqual(CONDITION_HEADERS);
    expect(headers(workbook.getWorksheet("热门话题")!)).toEqual(TOPIC_HEADERS);
    expect(headers(workbook.getWorksheet("热门视频")!)).toEqual(VIDEO_HEADERS);
    for (const sheet of workbook.worksheets) {
      expect(sheet.views).toContainEqual(expect.objectContaining({ state: "frozen", ySplit: 1 }));
      expect(sheet.autoFilter).toEqual({ from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } });
      expect(sheet.getRow(1).font.bold).toBe(true);
    }
  });

  it("uses numeric, date, hyperlink, and blank cells without inventing missing values", async () => {
    const workbook = await buildWorkbook(exportFixture);
    const results = workbook.getWorksheet("搜索结果")!;
    expect(results.getCell("I2").type).toBe(ExcelJS.ValueType.Number);
    expect(results.getCell("G2").value).toBeInstanceOf(Date);
    expect(results.getCell("P2").value).toEqual({ text: "打开原视频", hyperlink: "https://www.douyin.com/video/video-1" });
    expect(results.getCell("F2").value).toEqual({ text: "查看作者", hyperlink: "https://www.douyin.com/user/author-1" });
    expect(results.getCell("J3").value).toBeNull();
    expect(results.getCell("N3").value).toBeNull();
    expect(results.getCell("O3").value).toBeNull();
    expect(workbook.getWorksheet("视频拆解")!.getCell("B2").value).toBe("夏日露营攻略");
    const topics = workbook.getWorksheet("热门话题")!;
    expect(topics.getCell("C2").value).toBe("全部平台");
    expect(topics.getCell("E2").value).toBe("7天");
    expect(topics.getCell("K2").value).toEqual(new Date("2026-08-16T11:00:00.000Z"));
  });

  it("preserves values and types after xlsx serialization and reload", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "radar-workbook-test-")); temporaryDirectories.push(directory);
    const file = path.join(directory, "export.xlsx");
    await (await buildWorkbook(exportFixture)).xlsx.writeFile(file);
    const reloaded = new ExcelJS.Workbook(); await reloaded.xlsx.readFile(file);
    expect(reloaded.worksheets.map((sheet) => sheet.name)).toEqual(SHEETS);
    const results = reloaded.getWorksheet("搜索结果")!;
    expect(headers(results)).toEqual(RESULT_HEADERS);
    expect(results.getCell("I2").value).toBe(1_000);
    expect(results.getCell("G2").value).toBeInstanceOf(Date);
    expect(results.getCell("G2").numFmt).toBe("yyyy-mm-dd hh:mm:ss");
    expect(results.getCell("P2").value).toEqual({ text: "打开原视频", hyperlink: "https://www.douyin.com/video/video-1" });
    expect(results.getCell("J3").value).toBeNull();
    expect(reloaded.getWorksheet("视频拆解")!.getCell("C2").value).toBe("露营准备清单");
    expect(reloaded.getWorksheet("搜索条件")!.getCell("K2").value).toBeInstanceOf(Date);
  });
});
