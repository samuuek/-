import ExcelJS from "exceljs";

import type { StoredVideoAnalysis } from "../db/video-repository";
import type { TrendingScope, TrendingTopic, TrendingVideo, TrendingWindow } from "../../src/domain/trending";
import type { Platform, SearchResultRecord } from "../../src/domain/video";
import { videoStableKey } from "../../src/domain/video";

export type ExportScope = "current-filter" | "selected-only";

export interface ExportSearchConditions {
  query: string;
  hashtags: string[];
  platforms: Platform[];
  maxFollowers: number | null;
  minLikes: number | null;
  minLikeFollowerRatio: number | null;
  publishedWithinDays: number | null;
  perPlatformLimit: number;
}

export interface ExportInput {
  results: SearchResultRecord[];
  analyses: StoredVideoAnalysis[];
  searchConditions: ExportSearchConditions;
  trendingTopics: TrendingTopic[];
  trendingVideos: TrendingVideo[];
  trendingContext: { scope: TrendingScope; window: TrendingWindow; capturedAt: string };
  scope: ExportScope;
  generatedAt: string;
}

const HEADERS = {
  results: ["主题", "话题", "平台", "标题", "作者", "作者主页", "发布时间", "类型", "粉丝", "点赞", "评论", "收藏", "分享", "赞粉比", "评论赞比", "原视频", "匹配类型", "采集时间", "数据完整度"],
  analyses: ["视频标识", "标题", "摘要", "受众", "钩子", "内容结构", "识别文本", "脚本", "情绪", "痛点", "利益点", "行动引导", "爆点因素", "可复用公式", "分析完整度", "模型", "生成时间"],
  conditions: ["搜索词", "话题", "平台", "最大粉丝数", "最小点赞数", "最小赞粉比", "日期范围", "单平台上限", "导出范围", "结果数量", "导出时间"],
  topics: ["排名", "话题", "范围", "平台", "时间窗口", "相关视频数", "总互动量", "趋势", "热度分数", "数据完整度", "采集时间"],
  trendingVideos: ["排名", "视频标题", "作者", "平台", "发布时间", "粉丝", "点赞", "评论", "赞粉比", "热度分数", "原视频", "数据完整度", "采集时间"],
} as const;

function platformLabel(platform: Platform): string {
  return platform === "douyin" ? "抖音" : "小红书";
}

function trendingScopeLabel(scope: TrendingScope): string {
  if (scope === "all") return "全部平台";
  if (scope === "current-topic") return "当前主题";
  return platformLabel(scope);
}

function trendingWindowLabel(window: TrendingWindow): string {
  return window === "24h" ? "24小时" : window === "7d" ? "7天" : window === "30d" ? "30天" : "自定义";
}

function dateCell(value: string | null): Date | null {
  if (value === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function ratio(numerator: number | null, denominator: number | null): number | null {
  return numerator !== null && denominator !== null && denominator > 0 ? numerator / denominator : null;
}

function completeness(values: Array<number | null>): number {
  return values.filter((value) => value !== null).length / values.length;
}

function hyperlink(text: string, url: string): ExcelJS.CellHyperlinkValue {
  return { text, hyperlink: url };
}

function configureSheet(sheet: ExcelJS.Worksheet, headers: readonly string[]): void {
  sheet.columns = headers.map((header) => ({ header, key: header, width: Math.max(12, Math.min(32, header.length * 2 + 6)) }));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
  const header = sheet.getRow(1);
  header.height = 24;
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF315B7D" } };
  header.alignment = { vertical: "middle", horizontal: "center" };
  header.eachCell((cell) => { cell.border = { bottom: { style: "thin", color: { argb: "FFB7C9D6" } } }; });
}

function finishSheet(sheet: ExcelJS.Worksheet, dateColumns: number[], percentColumns: number[], hyperlinkColumns: number[] = []): void {
  for (const column of dateColumns) sheet.getColumn(column).numFmt = "yyyy-mm-dd hh:mm:ss";
  for (const column of percentColumns) sheet.getColumn(column).numFmt = "0.00%";
  for (const column of hyperlinkColumns) {
    sheet.getColumn(column).eachCell({ includeEmpty: false }, (cell, row) => {
      if (row > 1) cell.font = { color: { argb: "FF0563C1" }, underline: true };
    });
  }
  for (let row = 2; row <= sheet.rowCount; row += 1) {
    const current = sheet.getRow(row);
    current.alignment = { vertical: "top", wrapText: true };
    if (row % 2 === 1) current.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F7FA" } };
  }
}

export async function buildWorkbook(input: ExportInput): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "视频灵感雷达";
  workbook.created = dateCell(input.generatedAt) ?? new Date(0);

  const results = workbook.addWorksheet("搜索结果");
  configureSheet(results, HEADERS.results);
  for (const record of input.results) {
    results.addRow([
      input.searchConditions.query || null, record.hashtags.length === 0 ? null : record.hashtags.join("、"), platformLabel(record.platform),
      record.title, record.authorName, hyperlink("查看作者", record.authorUrl), dateCell(record.publishedAt), record.contentType,
      record.followers, record.likes, record.comments, record.collections, record.shares,
      ratio(record.likes, record.followers), ratio(record.comments, record.likes), hyperlink("打开原视频", record.canonicalUrl),
      record.matchType, dateCell(record.capturedAt), completeness([record.followers, record.likes, record.comments, record.collections, record.shares]),
    ]);
  }
  finishSheet(results, [7, 18], [14, 15, 19], [6, 16]);

  const analyses = workbook.addWorksheet("视频拆解");
  configureSheet(analyses, HEADERS.analyses);
  const titles = new Map<string, string>();
  for (const record of input.results) {
    titles.set(videoStableKey(record), record.title);
    titles.set(`${record.platform}:${record.canonicalUrl}`, record.title);
  }
  for (const stored of input.analyses) {
    const analysis = stored.analysis;
    analyses.addRow([
      stored.videoKey, titles.get(stored.videoKey) ?? null, analysis.summary, analysis.audience.join("、"), analysis.hook,
      analysis.structure.map((section) => `${section.section}：${section.purpose}${section.evidence === null ? "" : `（${section.evidence}）`}`).join("\n"),
      analysis.sourceText.text, analysis.script, analysis.emotions.join("、"), analysis.painPoints.join("、"), analysis.benefits.join("、"),
      analysis.callToAction, analysis.viralFactors.join("、"), analysis.reusableFormula,
      analysis.completeness === "full" ? "完整拆解" : "基础拆解", stored.modelIdentifier, dateCell(stored.createdAt),
    ]);
  }
  finishSheet(analyses, [17], []);

  const conditions = workbook.addWorksheet("搜索条件");
  configureSheet(conditions, HEADERS.conditions);
  conditions.addRow([
    input.searchConditions.query || null, input.searchConditions.hashtags.length === 0 ? null : input.searchConditions.hashtags.join("、"),
    input.searchConditions.platforms.map(platformLabel).join("、"), input.searchConditions.maxFollowers, input.searchConditions.minLikes,
    input.searchConditions.minLikeFollowerRatio,
    input.searchConditions.publishedWithinDays === null ? null : `近${input.searchConditions.publishedWithinDays}天`,
    input.searchConditions.perPlatformLimit, input.scope === "current-filter" ? "当前筛选结果" : "仅选中结果",
    input.results.length, dateCell(input.generatedAt),
  ]);
  finishSheet(conditions, [11], [6]);

  const topics = workbook.addWorksheet("热门话题");
  configureSheet(topics, HEADERS.topics);
  for (const topic of input.trendingTopics) {
    topics.addRow([
      topic.rank, topic.name, trendingScopeLabel(input.trendingContext.scope), topic.platforms.map(platformLabel).join("、"), trendingWindowLabel(input.trendingContext.window),
      topic.relatedVideoCount, topic.totalVisibleInteractions, topic.trend, topic.heatScore, topic.completeness.ratio, dateCell(input.trendingContext.capturedAt),
    ]);
  }
  finishSheet(topics, [11], [8, 10]);

  const trendingVideos = workbook.addWorksheet("热门视频");
  configureSheet(trendingVideos, HEADERS.trendingVideos);
  for (const video of input.trendingVideos) {
    trendingVideos.addRow([
      video.rank, video.title, video.authorName, platformLabel(video.platform), dateCell(video.publishedAt), video.followers,
      video.likes, video.comments, video.likeFollowerRatio, video.heatScore, hyperlink("打开原视频", video.canonicalUrl),
      video.completeness.ratio, dateCell(video.capturedAt),
    ]);
  }
  finishSheet(trendingVideos, [5, 13], [9, 12], [11]);

  return workbook;
}
