import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseXiaohongshuCount,
  parseXiaohongshuPublishedAt,
  parseXiaohongshuSearchCard,
} from "./xiaohongshu-parser";

const capturedAt = new Date("2026-08-16T10:00:00.000Z");

function fixtureCards(): Element[] {
  const fixturePath = path.resolve("tests/fixtures/xiaohongshu/search-results.html");
  const document = new DOMParser().parseFromString(readFileSync(fixturePath, "utf8"), "text/html");
  return [...document.querySelectorAll('[data-testid="note-item"]')];
}

describe("parseXiaohongshuSearchCard", () => {
  it("normalizes every visible field on an explicit Xiaohongshu video note", () => {
    const [card] = fixtureCards();

    expect(parseXiaohongshuSearchCard(card!, { now: capturedAt })).toEqual({
      platform: "xiaohongshu",
      platformVideoId: "64f1234567890abcdeffedc1",
      canonicalUrl: "https://www.xiaohongshu.com/explore/64f1234567890abcdeffedc1",
      authorPlatformId: "5f1234567890abcdeffedc11",
      authorName: "咖啡研究所",
      authorUrl: "https://www.xiaohongshu.com/user/profile/5f1234567890abcdeffedc11",
      title: "三分钟手冲咖啡教程 #咖啡 #手冲咖啡",
      body: "水温和粉水比都写在这里，适合新手。#咖啡",
      contentType: "video",
      hashtags: ["咖啡", "手冲咖啡"],
      publishedAt: "2026-08-16T08:00:00.000Z",
      followers: 12_000,
      likes: 34_000,
      comments: 856,
      collections: 2_500,
      shares: null,
      capturedAt: "2026-08-16T10:00:00.000Z",
    });
  });

  it("keeps absent and lower-bound metrics null instead of inventing exact values", () => {
    const [, imageCard, evidenceCard] = fixtureCards();

    expect(parseXiaohongshuSearchCard(imageCard!, { now: capturedAt })).toMatchObject({
      contentType: "image",
      likes: null,
      followers: null,
      comments: null,
      collections: null,
    });
    expect(parseXiaohongshuSearchCard(evidenceCard!, { now: capturedAt })).toMatchObject({
      contentType: "video",
      publishedAt: "2026-08-14T16:00:00.000Z",
      followers: null,
      likes: null,
      comments: null,
      collections: null,
    });
  });

  it("uses explicit note markers and otherwise requires visible video evidence", () => {
    const [, imageCard, evidenceCard] = fixtureCards();
    const unknownCard = evidenceCard!.cloneNode(true) as Element;
    unknownCard.querySelector("video")?.remove();
    const textCard = evidenceCard!.cloneNode(true) as Element;
    textCard.setAttribute("data-content-type", "text");

    expect(parseXiaohongshuSearchCard(imageCard!, { now: capturedAt }).contentType).toBe("image");
    expect(parseXiaohongshuSearchCard(textCard, { now: capturedAt }).contentType).toBe("text");
    expect(parseXiaohongshuSearchCard(evidenceCard!, { now: capturedAt }).contentType).toBe("video");
    expect(parseXiaohongshuSearchCard(unknownCard, { now: capturedAt }).contentType).toBeNull();
  });

  it("does not treat a hidden media placeholder as visible video evidence", () => {
    const [, , evidenceCard] = fixtureCards();
    const hiddenEvidenceCard = evidenceCard!.cloneNode(true) as Element;
    hiddenEvidenceCard.querySelector("video")?.setAttribute("hidden", "");

    expect(parseXiaohongshuSearchCard(hiddenEvidenceCard, { now: capturedAt }).contentType).toBeNull();
  });

  it.each([
    "https://example.com/explore/64f1234567890abcdeffedc1",
    "http://www.xiaohongshu.com/explore/64f1234567890abcdeffedc1",
    "https://www.xiaohongshu.com/search_result/64f1234567890abcdeffedc1",
  ])("rejects an unsafe or non-note target: %s", (href) => {
    const [fixtureCard] = fixtureCards();
    const card = fixtureCard!.cloneNode(true) as Element;
    card.querySelector('[data-field="note-link"]')?.setAttribute("href", href);

    expect(() => parseXiaohongshuSearchCard(card, { now: capturedAt })).toThrow(
      /official Xiaohongshu note URL/i,
    );
  });

  it("classifies malformed encoded author paths as a conservative card parse failure", () => {
    const [fixtureCard] = fixtureCards();
    const card = fixtureCard!.cloneNode(true) as Element;
    card.querySelector('[data-field="author"]')?.setAttribute("href", "/user/profile/%");

    expect(() => parseXiaohongshuSearchCard(card, { now: capturedAt })).toThrow(expect.objectContaining({
      name: "XiaohongshuCardParseError",
    }));
  });
});

describe("parseXiaohongshuCount", () => {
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
    expect(parseXiaohongshuCount(input)).toBe(expected);
  });
});

describe("parseXiaohongshuPublishedAt", () => {
  it.each([
    ["2小时前", "2026-08-16T08:00:00.000Z"],
    ["30分钟前", "2026-08-16T09:30:00.000Z"],
    ["3天前", "2026-08-13T10:00:00.000Z"],
    ["昨天 09:30", "2026-08-15T01:30:00.000Z"],
    ["08-15", "2026-08-14T16:00:00.000Z"],
    ["12-31", "2025-12-30T16:00:00.000Z"],
    ["2026-08-15", "2026-08-14T16:00:00.000Z"],
    ["2026-08-15 09:30", "2026-08-15T01:30:00.000Z"],
    ["刚刚", null],
    ["前天", null],
    ["2026年8-15", null],
    ["999999999999999天前", null],
  ] as const)("conservatively converts %s", (input, expected) => {
    expect(parseXiaohongshuPublishedAt(input, capturedAt)).toBe(expected);
  });
});
