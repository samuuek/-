import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseChineseCount,
  parseDouyinPublishedAt,
  parseDouyinSearchCard,
} from "./douyin-parser";

const capturedAt = new Date("2026-08-16T10:00:00.000Z");

function fixtureCards(): Element[] {
  const fixturePath = path.resolve("tests/fixtures/douyin/search-results.html");
  const document = new DOMParser().parseFromString(readFileSync(fixturePath, "utf8"), "text/html");
  return [...document.querySelectorAll('[data-e2e="search-result-card"]')];
}

describe("parseDouyinSearchCard", () => {
  it("normalizes every visible field on a Douyin video result", () => {
    const [card] = fixtureCards();

    expect(parseDouyinSearchCard(card!, { now: capturedAt })).toEqual({
      platform: "douyin",
      platformVideoId: "7345678901234567890",
      canonicalUrl: "https://www.douyin.com/video/7345678901234567890",
      authorPlatformId: "MS4wLjABAAAAfixture-one",
      authorName: "咖啡研究所",
      authorUrl: "https://www.douyin.com/user/MS4wLjABAAAAfixture-one",
      title: "三分钟手冲咖啡教程 #咖啡 #手冲咖啡",
      body: null,
      contentType: "video",
      hashtags: ["咖啡", "手冲咖啡"],
      publishedAt: "2026-08-16T08:00:00.000Z",
      followers: 12_000,
      likes: 34_000,
      comments: 856,
      collections: null,
      shares: null,
      capturedAt: "2026-08-16T10:00:00.000Z",
    });
  });

  it("keeps absent metrics null instead of inventing zero values", () => {
    const [, card] = fixtureCards();

    expect(parseDouyinSearchCard(card!, { now: capturedAt })).toMatchObject({
      platformVideoId: "7345678901234567891",
      canonicalUrl: "https://www.douyin.com/video/7345678901234567891",
      authorName: "城市漫游者",
      authorUrl: "https://www.douyin.com/user/MS4wLjABAAAAfixture-two",
      publishedAt: "2026-08-15T01:30:00.000Z",
      followers: null,
      likes: null,
      comments: null,
    });
  });

  it("retains hashtags visibly embedded in the title when separate hashtag links are absent", () => {
    const [fixtureCard] = fixtureCards();
    const card = fixtureCard!.cloneNode(true) as Element;
    card.querySelectorAll('[data-field="hashtag"]').forEach((node) => node.remove());

    expect(parseDouyinSearchCard(card, { now: capturedAt }).hashtags).toEqual(["咖啡", "手冲咖啡"]);
  });

  it("rejects a non-official or non-video target instead of emitting an unsafe URL", () => {
    const card = document.createElement("article");
    card.innerHTML = `
      <a data-field="video-link" href="https://example.com/video/123">video</a>
      <a data-field="author" href="/user/author-one">作者</a>
      <h2 data-field="title">标题</h2>
    `;

    expect(() => parseDouyinSearchCard(card, { now: capturedAt })).toThrow(/official Douyin video URL/i);
  });

  it("classifies malformed encoded paths as a conservative card parse failure", () => {
    const card = document.createElement("article");
    card.innerHTML = `
      <a data-field="video-link" href="/video/7345678901234567890">video</a>
      <a data-field="author" href="/user/%">作者</a>
      <h2 data-field="title">标题</h2>
    `;

    expect(() => parseDouyinSearchCard(card, { now: capturedAt })).toThrow(expect.objectContaining({
      name: "DouyinCardParseError",
    }));
  });
});

describe("parseChineseCount", () => {
  it.each([
    ["1.2万", 12_000],
    ["3.4w", 34_000],
    ["2.5K", 2_500],
    ["1,234", 1_234],
    ["0", 0],
    ["--", null],
    ["约一万", null],
    ["1.2345万", null],
    ["1,23", null],
    ["1万+", null],
    ["1000+", null],
  ] as const)("conservatively converts %s", (input, expected) => {
    expect(parseChineseCount(input)).toBe(expected);
  });
});

describe("parseDouyinPublishedAt", () => {
  it.each([
    ["2小时前", "2026-08-16T08:00:00.000Z"],
    ["30分钟前", "2026-08-16T09:30:00.000Z"],
    ["3天前", "2026-08-13T10:00:00.000Z"],
    ["昨天 09:30", "2026-08-15T01:30:00.000Z"],
    ["2026-08-15 09:30", "2026-08-15T01:30:00.000Z"],
    ["2026年8月15日 09:30", "2026-08-15T01:30:00.000Z"],
    ["前天", null],
    ["08-15", null],
    ["2026年8-15", null],
    ["999999999999999天前", null],
  ] as const)("conservatively converts %s", (input, expected) => {
    expect(parseDouyinPublishedAt(input, capturedAt)).toBe(expected);
  });
});
