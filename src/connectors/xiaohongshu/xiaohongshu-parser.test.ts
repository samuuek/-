import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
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

function cardWithControlledVideoEvidence(): { card: Element; video: Element; wrapper: HTMLElement } {
  const [, , fixtureCard] = fixtureCards();
  const card = document.importNode(fixtureCard!, true);
  card.removeAttribute("data-content-type");
  const video = card.querySelector("video")!;
  const wrapper = document.createElement("div");
  video.parentElement!.insertBefore(wrapper, video);
  wrapper.append(video);
  Object.defineProperty(video, "checkVisibility", { value: undefined, configurable: true });
  Object.defineProperty(video, "getClientRects", {
    value: () => [{ width: 320, height: 180 }],
    configurable: true,
  });
  return { card, video, wrapper };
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

  it("parses the current official search-card classes without inventing unavailable metrics", () => {
    const parsed = new DOMParser().parseFromString(`
      <section class="note-item" data-note-id="6a080fda000000003502d325">
        <a href="/explore/6a080fda000000003502d325"></a>
        <a class="cover mask ld" href="/search_result/6a080fda000000003502d325">
          <span class="play-icon"></span>
        </a>
        <div class="footer">
          <a class="title" href="/search_result/6a080fda000000003502d325">
            <span>40分钟学会 Codex！零基础终极教程</span>
          </a>
          <div class="card-bottom-wrapper">
            <a class="author" href="/user/profile/63b622ab00000000260066bd">
              <div class="name-time-wrapper">
                <div class="name">秋芝</div>
                <div class="time">05-16</div>
              </div>
            </a>
            <span class="like-wrapper"><span class="count">1.7万</span></span>
          </div>
        </div>
      </section>
    `, "text/html");
    const card = parsed.querySelector("section.note-item")!;
    const playIcon = card.querySelector(".play-icon")!;
    Object.defineProperty(playIcon, "checkVisibility", { value: () => true, configurable: true });

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt })).toMatchObject({
      platform: "xiaohongshu",
      platformVideoId: "6a080fda000000003502d325",
      canonicalUrl: "https://www.xiaohongshu.com/explore/6a080fda000000003502d325",
      authorPlatformId: "63b622ab00000000260066bd",
      authorName: "秋芝",
      title: "40分钟学会 Codex！零基础终极教程",
      contentType: "video",
      followers: null,
      likes: 17_000,
      comments: null,
      collections: null,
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
    const [, imageCard, fixtureVideoCard] = fixtureCards();
    const evidenceCard = fixtureVideoCard!.cloneNode(true) as Element;
    evidenceCard.removeAttribute("data-content-type");
    Object.defineProperty(evidenceCard.querySelector("video"), "checkVisibility", {
      value: () => true,
      configurable: true,
    });
    const unknownCard = evidenceCard.cloneNode(true) as Element;
    unknownCard.querySelector("video")?.remove();
    const textCard = evidenceCard.cloneNode(true) as Element;
    textCard.setAttribute("data-content-type", "text");

    expect(parseXiaohongshuSearchCard(imageCard!, { now: capturedAt }).contentType).toBe("image");
    expect(parseXiaohongshuSearchCard(textCard, { now: capturedAt }).contentType).toBe("text");
    expect(parseXiaohongshuSearchCard(evidenceCard, { now: capturedAt }).contentType).toBe("video");
    expect(parseXiaohongshuSearchCard(unknownCard, { now: capturedAt }).contentType).toBeNull();
  });

  it("does not treat a hidden media placeholder as visible video evidence", () => {
    const [, , evidenceCard] = fixtureCards();
    const hiddenEvidenceCard = evidenceCard!.cloneNode(true) as Element;
    hiddenEvidenceCard.removeAttribute("data-content-type");
    hiddenEvidenceCard.querySelector("video")?.setAttribute("hidden", "");

    expect(parseXiaohongshuSearchCard(hiddenEvidenceCard, { now: capturedAt }).contentType).toBeNull();
  });

  it("prefers Chromium checkVisibility with opacity and visibility checks", () => {
    const { card, video } = cardWithControlledVideoEvidence();
    const checkVisibility = vi.fn(() => true);
    Object.defineProperty(video, "checkVisibility", { value: checkVisibility, configurable: true });

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt }).contentType).toBe("video");
    expect(checkVisibility).toHaveBeenCalledWith({
      checkOpacity: true,
      checkVisibilityCSS: true,
    });
  });

  it("rejects aria-hidden ancestors before trusting Chromium checkVisibility", () => {
    const { card, video, wrapper } = cardWithControlledVideoEvidence();
    wrapper.setAttribute("aria-hidden", "true");
    const checkVisibility = vi.fn(() => true);
    Object.defineProperty(video, "checkVisibility", { value: checkVisibility, configurable: true });

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt }).contentType).toBeNull();
    expect(checkVisibility).not.toHaveBeenCalled();
  });

  it("fallback keeps a native video with a confirmed layout box and visible ancestors", () => {
    const { card } = cardWithControlledVideoEvidence();

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt }).contentType).toBe("video");
  });

  it.each([
    ["hidden attribute", (wrapper: HTMLElement) => wrapper.setAttribute("hidden", "")],
    ["aria-hidden", (wrapper: HTMLElement) => wrapper.setAttribute("aria-hidden", "true")],
    ["display none", (wrapper: HTMLElement) => { wrapper.style.display = "none"; }],
    ["hidden visibility", (wrapper: HTMLElement) => { wrapper.style.visibility = "hidden"; }],
    ["zero opacity", (wrapper: HTMLElement) => { wrapper.style.opacity = "0"; }],
  ])("fallback rejects video evidence under a %s ancestor", (_name, hideAncestor) => {
    const { card, wrapper } = cardWithControlledVideoEvidence();
    hideAncestor(wrapper);

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt }).contentType).toBeNull();
  });

  it("fallback rejects a candidate hidden on itself", () => {
    const { card, video } = cardWithControlledVideoEvidence();
    video.setAttribute("aria-hidden", "true");

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt }).contentType).toBeNull();
  });

  it("fallback rejects a candidate without a layout box", () => {
    const { card, video } = cardWithControlledVideoEvidence();
    Object.defineProperty(video, "getClientRects", { value: () => [], configurable: true });

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt }).contentType).toBeNull();
  });

  it.each([
    ["zero width", [{ width: 0, height: 180 }], null],
    ["zero height", [{ width: 320, height: 0 }], null],
    ["multiple zero-area rectangles", [{ width: 0, height: 180 }, { width: 320, height: 0 }], null],
    ["one positive rectangle among zero-area rectangles", [
      { width: 0, height: 180 },
      { width: 320, height: 180 },
      { width: 320, height: 0 },
    ], "video"],
    ["positive bounds-only rectangle", [{ left: 10, right: 330, top: 20, bottom: 200 }], "video"],
    ["zero-area bounds-only rectangle", [{ left: 10, right: 10, top: 20, bottom: 200 }], null],
    ["unconfirmed rectangle dimensions", [{ left: 10, top: 20 }], null],
  ] as const)("fallback classifies %s conservatively", (_name, rectangles, expected) => {
    const { card, video } = cardWithControlledVideoEvidence();
    Object.defineProperty(video, "getClientRects", {
      value: () => rectangles,
      configurable: true,
    });

    expect(parseXiaohongshuSearchCard(card, { now: capturedAt }).contentType).toBe(expected);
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
