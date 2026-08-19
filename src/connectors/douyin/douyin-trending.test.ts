import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { describe, expect, it, vi } from "vitest";

import { BrowserPolicy } from "../../../electron/browser/browser-policy";
import type { RecoveryPage } from "../../../electron/browser/session-manager";
import type { TrendingRequest } from "../../domain/trending";
import type { VideoRecord } from "../../domain/video";
import { DouyinTrendingConnector, parseDouyinTrendingCard } from "./douyin-trending";

const now = new Date("2026-08-16T10:00:00.000Z");
const request: TrendingRequest = { scope: "douyin", window: "7d", startAt: null, endAt: null, limit: 5 };

function fixtureCards(): Element[] {
  const html = readFileSync(path.resolve("tests/fixtures/douyin/trending.html"), "utf8");
  return [...new DOMParser().parseFromString(html, "text/html").querySelectorAll('[data-e2e="hot-video-card"]')];
}

function fakePage(options: { url?: string; text?: string; cards?: Element[]; onScroll?: () => void } = {}) {
  const cards = options.cards ?? fixtureCards();
  let scrollCount = 0;
  const page = {
    url: vi.fn(() => options.url ?? "https://www.douyin.com/hot"),
    title: vi.fn(async () => "抖音热点"),
    goto: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    bringToFront: vi.fn(async () => undefined),
    isClosed: vi.fn(() => false),
    evaluate: vi.fn(async () => { scrollCount += 1; options.onScroll?.(); }),
    locator: vi.fn((selector: string) => selector === "body" ? {
      innerText: vi.fn(async () => options.text ?? "热点 视频 作者 点赞 评论"),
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
    connector: new DouyinTrendingConnector({
      sessionManager,
      browserPolicy: policy,
      now: () => now,
      pollForProgress,
      initialPollAttempts: 2,
      postAdvancePollAttempts: 1,
    }),
  };
}

async function collect(connector: DouyinTrendingConnector, input = request, signal = new AbortController().signal) {
  const records: VideoRecord[] = [];
  for await (const record of connector.discover(input, signal)) records.push(record);
  return records;
}

describe("Douyin visible trending adapter", () => {
  it("parses stable identity and only visible public card fields", () => {
    expect(parseDouyinTrendingCard(fixtureCards()[0]!, { now })).toEqual({
      platform: "douyin",
      platformVideoId: "7450000000000000001",
      canonicalUrl: "https://www.douyin.com/video/7450000000000000001",
      authorPlatformId: "MS4wLjABAAAAsynthetic-hot-one",
      authorName: "城市早餐局",
      authorUrl: "https://www.douyin.com/user/MS4wLjABAAAAsynthetic-hot-one",
      title: "五分钟早餐挑战 #早餐灵感 #上班族",
      body: "只使用正常可见的厨房画面。",
      contentType: "video",
      hashtags: ["早餐灵感", "上班族"],
      publishedAt: "2026-08-16T08:00:00.000Z",
      followers: 12_000,
      likes: 86_000,
      comments: 1_234,
      collections: null,
      shares: null,
      capturedAt: now.toISOString(),
    });
  });

  it("keeps absent metrics null rather than inferring them", () => {
    expect(parseDouyinTrendingCard(fixtureCards()[1]!, { now })).toMatchObject({
      followers: null, likes: null, comments: null, collections: null, shares: null,
    });
  });

  it("uses the normal authenticated hot page, strict limit, and stable deduplication", async () => {
    const cards = fixtureCards();
    const { connector, page } = harness(fakePage({ cards: [cards[0]!, cards[0]!.cloneNode(true) as Element, cards[1]!] }));
    const records = await collect(connector, { ...request, limit: 5 });

    expect(records.map((record) => record.platformVideoId)).toEqual(["7450000000000000001", "7450000000000000002"]);
    expect(connector.version).toMatch(/^douyin-visible-trending-/);
    expect(page.goto).toHaveBeenCalledWith("https://www.douyin.com/hot", { waitUntil: "domcontentloaded" });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("never yields more than the requested Top 5 even when more visible cards exist", async () => {
    const template = fixtureCards()[0]!;
    const cards = Array.from({ length: 6 }, (_, index) => {
      const card = template.cloneNode(true) as Element;
      card.querySelector('[data-field="video-link"]')!.setAttribute("href", `/video/745000000000000001${index}`);
      return card;
    });
    const { connector, page } = harness(fakePage({ cards }));

    await expect(collect(connector)).resolves.toHaveLength(5);
    expect(page._scrollCount()).toBe(0);
  });

  it("fills a 24-hour result from the sixth card when the first five visible cards are stale", async () => {
    const template = fixtureCards()[0]!;
    const cards = Array.from({ length: 6 }, (_, index) => {
      const card = template.cloneNode(true) as Element;
      card.querySelector('[data-field="video-link"]')!.setAttribute("href", `/video/745000000000000011${index}`);
      card.querySelector('[data-field="published"]')!.textContent = [
        "3天前", "3天前", "2026-08-17 09:30", "前天", "not-a-date", "30分钟前",
      ][index]!;
      return card;
    });
    const { connector } = harness(fakePage({ cards }));

    await expect(collect(connector, { ...request, window: "24h" })).resolves.toMatchObject([
      { platformVideoId: "7450000000000000115", publishedAt: "2026-08-16T09:30:00.000Z" },
    ]);
  });

  it("keeps bounded scrolling while newly encountered cards are stale until a fresh card appears", async () => {
    const template = fixtureCards()[0]!;
    const makeCard = (id: string, published: string) => {
      const card = template.cloneNode(true) as Element;
      card.querySelector('[data-field="video-link"]')!.setAttribute("href", `/video/${id}`);
      card.querySelector('[data-field="published"]')!.textContent = published;
      return card;
    };
    const cards = [makeCard("7450000000000000200", "3天前")];
    let advances = 0;
    const page = fakePage({ cards, onScroll: () => {
      advances += 1;
      cards.push(makeCard(`745000000000000020${advances}`, advances < 3 ? "3天前" : "30分钟前"));
    } });
    const { connector } = harness(page);

    const records = await collect(connector, { ...request, window: "24h" });
    expect(records).toHaveLength(5);
    expect(records[0]).toMatchObject({ platformVideoId: "7450000000000000203" });
    expect(page._scrollCount()).toBe(7);
  });

  it("waits for bounded SPA hydration before parsing cards", async () => {
    const cards: Element[] = [];
    let polls = 0;
    const page = fakePage({ cards });
    const { connector } = harness(page, async () => { polls += 1; cards.push(fixtureCards()[0]!); });

    await expect(collect(connector)).resolves.toHaveLength(1);
    expect(polls).toBe(1);
  });

  it("pauses immediately on visible verification and retains that page for manual action", async () => {
    const { connector, page, sessionManager } = harness(fakePage({ text: "请完成验证后继续浏览" }));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError", reason: "verification-required",
      metadata: { platform: "douyin" },
    });
    expect(sessionManager.retainRecoveryPage).toHaveBeenCalledWith("douyin", page, {
      owner: "trending", expectedRoute: "trending",
    });
    expect(page.close).not.toHaveBeenCalled();
  });

  it("claims only the trending recovery page on retry and does not renavigate it", async () => {
    const { connector, page, sessionManager } = harness();
    sessionManager.claimRecoveryPage.mockResolvedValueOnce(page);

    await expect(collect(connector)).resolves.toHaveLength(2);
    expect(sessionManager.claimRecoveryPage).toHaveBeenCalledWith("douyin", {
      owner: "trending", expectedRoute: "trending",
    });
    expect(page.goto).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("rejects an official non-discovery route after navigation but prioritizes verification", async () => {
    const ordinary = harness(fakePage({ url: "https://www.douyin.com/user/example" }));
    await expect(collect(ordinary.connector)).rejects.toMatchObject({ reason: "unsupported-page" });

    const challenged = harness(fakePage({
      url: "https://www.douyin.com/user/example",
      text: "请完成验证后继续浏览",
    }));
    await expect(collect(challenged.connector)).rejects.toMatchObject({ reason: "verification-required" });
  });

  it("fails closed with a typed unsupported pause when a visible card schema drifts", async () => {
    const invalid = fixtureCards()[0]!.cloneNode(true) as Element;
    invalid.querySelector('[data-field="video-link"]')?.remove();
    const { connector, page } = harness(fakePage({ cards: [invalid] }));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError", reason: "unsupported-page",
      metadata: { platform: "douyin" },
    });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("honors abort between yielded records and closes its temporary page", async () => {
    const controller = new AbortController();
    const { connector, page } = harness();
    const iterator = connector.discover(request, controller.signal)[Symbol.asyncIterator]();
    await iterator.next();
    controller.abort();

    await expect(iterator.next()).rejects.toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
  });
});
