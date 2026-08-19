import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { describe, expect, it, vi } from "vitest";

import { BrowserPolicy } from "../../../electron/browser/browser-policy";
import type { RecoveryPage } from "../../../electron/browser/session-manager";
import type { TrendingRequest } from "../../domain/trending";
import type { VideoRecord } from "../../domain/video";
import { parseXiaohongshuTrendingCard, XiaohongshuTrendingConnector } from "./xiaohongshu-trending";

const now = new Date("2026-08-16T10:00:00.000Z");
const request: TrendingRequest = { scope: "xiaohongshu", window: "7d", startAt: null, endAt: null, limit: 5 };

function fixtureCards(): Element[] {
  const html = readFileSync(path.resolve("tests/fixtures/xiaohongshu/trending.html"), "utf8");
  return [...new DOMParser().parseFromString(html, "text/html").querySelectorAll('[data-testid="hot-note-item"]')];
}

function fakePage(options: { url?: string; text?: string; cards?: Element[]; onScroll?: () => void } = {}) {
  const cards = options.cards ?? fixtureCards();
  let scrollCount = 0;
  const page = {
    url: vi.fn(() => options.url ?? "https://www.xiaohongshu.com/explore"),
    title: vi.fn(async () => "小红书发现"),
    goto: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    bringToFront: vi.fn(async () => undefined),
    isClosed: vi.fn(() => false),
    evaluate: vi.fn(async () => { scrollCount += 1; options.onScroll?.(); }),
    locator: vi.fn((selector: string) => selector === "body" ? {
      innerText: vi.fn(async () => options.text ?? "发现 视频 笔记 作者 点赞 评论 收藏"),
    } : {
      count: vi.fn(async () => cards.length),
      nth: (index: number) => ({
        isVisible: vi.fn(async () => !cards[index]?.hasAttribute("data-hidden")),
        evaluate: vi.fn(async (snapshot: (element: Element) => unknown) => snapshot(cards[index]!)),
      }),
    }),
    _scrollCount: () => scrollCount,
  };
  return page;
}

function harness(page = fakePage(), pollForProgress: (signal: AbortSignal) => Promise<void> = async () => undefined) {
  const sessionManager = {
    getContext: vi.fn(async () => ({
      close: vi.fn(async () => undefined),
      openLoginPage: vi.fn(async () => undefined),
      newPage: vi.fn(async () => page as unknown as Page),
    })),
    retainRecoveryPage: vi.fn(async () => undefined),
    claimRecoveryPage: vi.fn(async (): Promise<RecoveryPage | null> => null),
  };
  const policy = new BrowserPolicy({ random: () => 0 });
  vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
  return {
    page,
    sessionManager,
    connector: new XiaohongshuTrendingConnector({
      sessionManager,
      browserPolicy: policy,
      now: () => now,
      pollForProgress,
      initialPollAttempts: 2,
      postAdvancePollAttempts: 1,
    }),
  };
}

async function collect(connector: XiaohongshuTrendingConnector, input = request, signal = new AbortController().signal) {
  const records: VideoRecord[] = [];
  for await (const record of connector.discover(input, signal)) records.push(record);
  return records;
}

describe("Xiaohongshu visible trending adapter", () => {
  it("parses stable identity and every visible public metric", () => {
    expect(parseXiaohongshuTrendingCard(fixtureCards()[0]!, { now })).toEqual({
      platform: "xiaohongshu",
      platformVideoId: "66c100000000000000000001",
      canonicalUrl: "https://www.xiaohongshu.com/explore/66c100000000000000000001",
      authorPlatformId: "5f1000000000000000000001",
      authorName: "一人食研究所",
      authorUrl: "https://www.xiaohongshu.com/user/profile/5f1000000000000000000001",
      title: "一锅到底的晚餐 #一人食 #快速晚餐",
      body: "公开卡片上的简短说明。",
      contentType: "video",
      hashtags: ["一人食", "快速晚餐"],
      publishedAt: "2026-08-16T09:30:00.000Z",
      followers: 8_500,
      likes: 34_000,
      comments: 856,
      collections: 2_500,
      shares: null,
      capturedAt: now.toISOString(),
    });
  });

  it("keeps missing visible values null", () => {
    expect(parseXiaohongshuTrendingCard(fixtureCards()[1]!, { now })).toMatchObject({
      followers: null, likes: null, comments: null, collections: null, shares: null,
    });
  });

  it("uses the normal authenticated discovery page, strict limit, and stable deduplication", async () => {
    const cards = fixtureCards();
    const { connector, page } = harness(fakePage({ cards: [cards[0]!, cards[0]!.cloneNode(true) as Element, cards[1]!] }));
    const records = await collect(connector);

    expect(records.map((record) => record.platformVideoId)).toEqual(["66c100000000000000000001", "66c100000000000000000002"]);
    expect(connector.version).toMatch(/^xiaohongshu-visible-trending-/);
    expect(page.goto).toHaveBeenCalledWith("https://www.xiaohongshu.com/explore", { waitUntil: "domcontentloaded" });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("fills a 24-hour result from the sixth card when the first five visible cards are stale", async () => {
    const template = fixtureCards()[0]!;
    const cards = Array.from({ length: 6 }, (_, index) => {
      const card = template.cloneNode(true) as Element;
      card.querySelector('[data-field="note-link"]')!.setAttribute("href", `/explore/66c10000000000000000001${index}`);
      card.querySelector('[data-field="published"]')!.textContent = [
        "3天前", "3天前", "2026-08-17 09:30", "刚刚", "not-a-date", "30分钟前",
      ][index]!;
      return card;
    });
    const { connector } = harness(fakePage({ cards }));

    await expect(collect(connector, { ...request, window: "24h" })).resolves.toMatchObject([
      { platformVideoId: "66c100000000000000000015", publishedAt: "2026-08-16T09:30:00.000Z" },
    ]);
  });

  it("pauses immediately on login expiry and retains the visible page", async () => {
    const { connector, page, sessionManager } = harness(fakePage({ text: "请登录后继续浏览" }));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError", reason: "login-expired",
      metadata: { platform: "xiaohongshu" },
    });
    expect(sessionManager.retainRecoveryPage).toHaveBeenCalledWith("xiaohongshu", page, {
      owner: "trending", expectedRoute: "trending",
    });
    expect(page.close).not.toHaveBeenCalled();
  });

  it("claims only the trending recovery page on retry and does not renavigate it", async () => {
    const { connector, page, sessionManager } = harness();
    sessionManager.claimRecoveryPage.mockResolvedValueOnce(page);

    await expect(collect(connector)).resolves.toHaveLength(2);
    expect(sessionManager.claimRecoveryPage).toHaveBeenCalledWith("xiaohongshu", {
      owner: "trending", expectedRoute: "trending",
    });
    expect(page.goto).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("rejects an official non-discovery route after navigation but prioritizes login expiry", async () => {
    const ordinary = harness(fakePage({ url: "https://www.xiaohongshu.com/user/profile/example" }));
    await expect(collect(ordinary.connector)).rejects.toMatchObject({ reason: "unsupported-page" });

    const loggedOut = harness(fakePage({
      url: "https://www.xiaohongshu.com/user/profile/example",
      text: "请登录后继续浏览",
    }));
    await expect(collect(loggedOut.connector)).rejects.toMatchObject({ reason: "login-expired" });
  });

  it("fails closed with a typed unsupported pause when a visible video card schema drifts", async () => {
    const invalid = fixtureCards()[0]!.cloneNode(true) as Element;
    invalid.querySelector('[data-field="author"]')?.remove();
    const { connector, page } = harness(fakePage({ cards: [invalid] }));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError", reason: "unsupported-page",
      metadata: { platform: "xiaohongshu" },
    });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("returns after a bounded no-progress sequence instead of scrolling forever", async () => {
    const [first] = fixtureCards();
    const page = fakePage({ cards: [first!] });
    const { connector } = harness(page);
    const records = await collect(connector, { ...request, limit: 5 });

    expect(records).toHaveLength(1);
    expect(page._scrollCount()).toBeLessThanOrEqual(5);
  });

  it("closes its temporary page when the consumer returns early", async () => {
    const { connector, page } = harness();
    const iterator = connector.discover(request, new AbortController().signal)[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.();

    expect(page.close).toHaveBeenCalledOnce();
  });
});
