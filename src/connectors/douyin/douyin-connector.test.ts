import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import { BrowserPolicy, ConnectorPauseError } from "../../../electron/browser/browser-policy";
import type { AccountStatus, PersistentBrowserContext } from "../../../electron/browser/session-manager";
import type { SearchRequest } from "../platform-connector";
import {
  DouyinConnector,
  DouyinSelectorDriftError,
  douyinVideoStableKey,
} from "./douyin-connector";

const request: SearchRequest = {
  query: "咖啡 茶",
  hashtags: ["#手冲 咖啡"],
  filters: {
    platforms: ["douyin"],
    maxFollowers: null,
    minLikes: null,
    minLikeFollowerRatio: null,
    publishedWithinDays: null,
    perPlatformLimit: 2,
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
}

function fixtureCards(): Element[] {
  const fixturePath = path.resolve("tests/fixtures/douyin/search-results.html");
  const document = new DOMParser().parseFromString(readFileSync(fixturePath, "utf8"), "text/html");
  return [...document.querySelectorAll('[data-e2e="search-result-card"]')];
}

function cardWithVideoId(card: Element, platformVideoId: string): Element {
  const clone = card.cloneNode(true) as Element;
  clone.querySelector('[data-field="video-link"]')?.setAttribute("href", `/video/${platformVideoId}`);
  return clone;
}

interface FakePageOptions {
  url?: string | (() => string);
  title?: string | (() => string | Promise<string>);
  text?: string | (() => string | Promise<string>);
  textAfterScroll?: string;
  cards?: Element[];
  initialCardCount?: number;
  cardCountAtScroll?: (scrollCount: number) => number;
}

function fakePage(options: FakePageOptions = {}) {
  const cards = options.cards ?? fixtureCards();
  let availableCards: number | null = options.initialCardCount ?? null;
  let scrollCount = 0;
  const close = vi.fn(async () => undefined);
  const goto = vi.fn(async () => undefined);
  const scroll = vi.fn(async () => {
    scrollCount += 1;
    if (options.cardCountAtScroll === undefined) availableCards = null;
  });
  const resolve = <T>(value: T | (() => T), fallback: T): T =>
    typeof value === "function" ? (value as () => T)() : (value ?? fallback);
  return {
    goto,
    url: () => resolve(options.url, "https://www.douyin.com/search/coffee"),
    title: vi.fn(async () => resolve(options.title, "咖啡 搜索结果")),
    locator: vi.fn((selector: string) => {
      if (selector === "body") {
        return {
          innerText: vi.fn(async () => scrollCount > 0 && options.textAfterScroll !== undefined
            ? options.textAfterScroll
            : resolve(options.text, "咖啡 搜索 视频 作者 点赞 评论")),
        };
      }
      return {
        count: vi.fn(async () => options.cardCountAtScroll?.(scrollCount) ?? availableCards ?? cards.length),
        nth: (index: number) => ({
          isVisible: vi.fn(async () => cards[index]?.getAttribute("data-hidden") !== "true"),
          evaluate: vi.fn(async (reader: (element: Element) => unknown) => reader(cards[index]!)),
        }),
      };
    }),
    evaluate: scroll,
    close,
    _scroll: scroll,
    _scrollCount: () => scrollCount,
  };
}

function harness(
  page = fakePage(),
  policy = new BrowserPolicy({ random: () => 0 }),
  connectorOptions: Record<string, unknown> = {},
) {
  const contextClose = vi.fn(async () => undefined);
  const context = {
    close: contextClose,
    openLoginPage: vi.fn(async () => undefined),
    detectStatus: vi.fn(async () => "authenticated" as const),
    newPage: vi.fn(async () => page as unknown as Page),
  } satisfies PersistentBrowserContext;
  const sessionManager = {
    getStatus: vi.fn(async (): Promise<AccountStatus> => "authenticated"),
    getContext: vi.fn(async (): Promise<PersistentBrowserContext | null> => context),
    retainRecoveryPage: vi.fn(async () => undefined),
    claimRecoveryPage: vi.fn(async () => null as Page | null),
  };
  const connector = new DouyinConnector({
    sessionManager,
    browserPolicy: policy,
    now: () => new Date("2026-08-16T10:00:00.000Z"),
    ...connectorOptions,
  });
  return { connector, context, contextClose, page, sessionManager };
}

async function collect(connector: DouyinConnector, searchRequest = request, signal = new AbortController().signal) {
  const records = [];
  for await (const record of connector.search(searchRequest, signal)) records.push(record);
  return records;
}

describe("DouyinConnector", () => {
  it("prefers platform video ID and falls back to canonical URL for duplicate identity", () => {
    const record = {
      platform: "douyin" as const,
      platformVideoId: "7345678901234567890",
      canonicalUrl: "https://www.douyin.com/video/7345678901234567890",
    };

    expect(douyinVideoStableKey(record)).toBe("id:7345678901234567890");
    expect(douyinVideoStableKey({ ...record, canonicalUrl: "https://www.douyin.com/video/other" }))
      .toBe("id:7345678901234567890");
    expect(douyinVideoStableKey({ ...record, platformVideoId: null })).toBe(
      "url:https://www.douyin.com/video/7345678901234567890",
    );
  });

  it.each([
    ["authenticated", "authenticated"],
    ["expired", "expired"],
    ["verification-required", "expired"],
    ["logged-out", "expired"],
  ] as const)("maps session status %s to connector login state %s", async (status, expected) => {
    const { connector, sessionManager } = harness();
    sessionManager.getStatus.mockResolvedValueOnce(status);

    await expect(connector.checkLogin(new AbortController().signal)).resolves.toBe(expected);
  });

  it("aborts immediately while session status is pending and handles its late rejection", async () => {
    const controller = new AbortController();
    const pendingStatus = deferred<AccountStatus>();
    const { connector, sessionManager } = harness();
    sessionManager.getStatus.mockImplementationOnce(() => pendingStatus.promise);
    let observedFailure: unknown;
    const completion = connector.checkLogin(controller.signal).then(
      () => undefined,
      (error: unknown) => { observedFailure = error; },
    );
    await flushMicrotasks();

    controller.abort();
    await flushMicrotasks();
    const failureAtAbort = observedFailure;
    pendingStatus.reject(new Error("late status failure"));
    await completion;

    expect(failureAtAbort).toMatchObject({ name: "AbortError" });
  });

  it("uses the authenticated session page, encodes topic and hashtag input, preserves visible order, and enforces the cap", async () => {
    const { connector, context, contextClose, page } = harness();

    const records = await collect(connector);

    expect(page.goto).toHaveBeenCalledWith(
      "https://www.douyin.com/search/%E5%92%96%E5%95%A1%20%E8%8C%B6%20%23%E6%89%8B%E5%86%B2%20%E5%92%96%E5%95%A1",
      { waitUntil: "domcontentloaded" },
    );
    expect(records.map((record) => record.platformVideoId)).toEqual([
      "7345678901234567890",
      "7345678901234567891",
    ]);
    expect(context.newPage).toHaveBeenCalledOnce();
    expect(page.close).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
  });

  it.each([
    ["logged-out", { title: "登录", text: "请登录后继续浏览", url: "https://www.douyin.com/login" }, "login-expired", true],
    ["verification", { title: "安全验证", text: "请完成验证", url: "https://www.douyin.com/verify" }, "verification-required", true],
    ["unsupported", { title: "页面升级中", text: "当前页面暂不支持", url: "https://www.douyin.com/unsupported" }, "unsupported-page", false],
  ] as const)("maps a %s page to a typed connector pause", async (_name, pageOptions, reason, retained) => {
    const { connector, page, sessionManager } = harness(fakePage(pageOptions));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason,
    });
    if (retained) {
      expect(sessionManager.retainRecoveryPage).toHaveBeenCalledWith("douyin", page);
      expect(page.close).not.toHaveBeenCalled();
    } else {
      expect(sessionManager.retainRecoveryPage).not.toHaveBeenCalled();
      expect(page.close).toHaveBeenCalledOnce();
    }
  });

  it("claims the retained live search page on resume and does not navigate it again", async () => {
    const page = fakePage();
    const { connector, context, sessionManager } = harness(page);
    sessionManager.claimRecoveryPage.mockResolvedValueOnce(page as unknown as Page);

    const records = [];
    for await (const record of connector.search(request, new AbortController().signal, {
      platform: "douyin",
      uniqueScanned: 0,
      uniqueMatched: 0,
      seenKeys: [],
    })) records.push(record);

    expect(records).toHaveLength(2);
    expect(sessionManager.claimRecoveryPage).toHaveBeenCalledWith("douyin");
    expect(context.newPage).not.toHaveBeenCalled();
    expect(page.goto).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("uses restart cursor keys to skip replayed records and collect only the remaining limit", async () => {
    const cards = fixtureCards();
    const page = fakePage({ cards: [cards[0]!, cards[1]!] });
    const { connector } = harness(page);

    const records = [];
    for await (const record of connector.search(request, new AbortController().signal, {
      platform: "douyin",
      uniqueScanned: 1,
      uniqueMatched: 1,
      seenKeys: ["id:7345678901234567890"],
    })) records.push(record);

    expect(records.map((record) => record.platformVideoId)).toEqual(["7345678901234567891"]);
  });

  it("advances past an all-seen first screen and yields a newly revealed video", async () => {
    const [first, second] = fixtureCards();
    const page = fakePage({ cards: [first!, second!], initialCardCount: 1 });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      initialPollAttempts: 1,
      postAdvancePollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    const records = [];
    for await (const record of connector.search(request, new AbortController().signal, {
      platform: "douyin",
      uniqueScanned: 1,
      uniqueMatched: 1,
      seenKeys: ["id:7345678901234567890"],
    })) records.push(record);

    expect(records.map((record) => record.platformVideoId)).toEqual(["7345678901234567891"]);
    expect(page._scrollCount()).toBe(1);
  });

  it("traverses a 49-video replay prefix for more than two scrolls before yielding the final video", async () => {
    const [template] = fixtureCards();
    const ids = Array.from({ length: 50 }, (_, index) => (7345678901234567800n + BigInt(index)).toString());
    const page = fakePage({
      cards: ids.map((id) => cardWithVideoId(template!, id)),
      cardCountAtScroll: (scrollCount) => Math.min(50, 10 + scrollCount * 10),
    });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      initialPollAttempts: 1,
      postAdvancePollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    const records = [];
    for await (const record of connector.search({
      ...request,
      filters: { ...request.filters, perPlatformLimit: 50 },
    }, new AbortController().signal, {
      platform: "douyin",
      uniqueScanned: 49,
      uniqueMatched: 49,
      seenKeys: ids.slice(0, 49).map((id) => `id:${id}`),
    })) records.push(record);

    expect(records.map((record) => record.platformVideoId)).toEqual([ids[49]]);
    expect(page._scrollCount()).toBe(4);
  });

  it("ends a fully replayed result set normally after a bounded number of no-progress scrolls", async () => {
    const [first] = fixtureCards();
    const page = fakePage({ cards: [first!] });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      initialPollAttempts: 1,
      postAdvancePollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    const records = [];
    for await (const record of connector.search(request, new AbortController().signal, {
      platform: "douyin",
      uniqueScanned: 1,
      uniqueMatched: 1,
      seenKeys: ["id:7345678901234567890"],
    })) records.push(record);

    expect(records).toEqual([]);
    expect(page._scrollCount()).toBe(2);
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("preserves a typed page-state pause when retention and fallback cleanup both fail", async () => {
    const page = fakePage({ title: "安全验证", text: "请完成验证" });
    page.close.mockRejectedValueOnce(new Error("temporary page close failed"));
    const { connector, sessionManager } = harness(page);
    sessionManager.retainRecoveryPage.mockRejectedValueOnce(new Error("recovery owner unavailable"));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "verification-required",
    });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("redacts the Douyin search path and query from recovery metadata", async () => {
    const page = fakePage({
      url: "https://www.douyin.com/search/%E7%A7%81%E5%AF%86%E8%AF%8D?source=private#token",
      title: "安全验证",
      text: "请完成验证",
    });
    const { connector } = harness(page);

    await expect(collect(connector)).rejects.toMatchObject({
      reason: "verification-required",
      metadata: {
        platform: "douyin",
        diagnostic: "douyin-verification-required",
        pageUrl: "https://www.douyin.com/search",
      },
    });
  });

  it("does not let a stuck close delay a primary pause beyond the cleanup timeout", async () => {
    vi.useFakeTimers();
    try {
      const closeGate = deferred<undefined>();
      const page = fakePage({ title: "安全验证", text: "请完成验证" });
      page.close.mockImplementationOnce(() => closeGate.promise);
      const { connector, sessionManager } = harness(page);
      sessionManager.retainRecoveryPage.mockRejectedValueOnce(new Error("recovery owner unavailable"));
      let observedFailure: unknown;
      const completion = collect(connector).then(
        () => undefined,
        (error: unknown) => { observedFailure = error; },
      );
      await flushMicrotasks(30);
      expect(page.close).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(2_000);
      await flushMicrotasks();
      const failureAtTimeout = observedFailure;
      closeGate.resolve(undefined);
      await completion;

      expect(failureAtTimeout).toMatchObject({
        name: "ConnectorPauseError",
        reason: "verification-required",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a fixed cleanup failure after otherwise normal completion", async () => {
    const page = fakePage({ text: "暂无搜索结果" });
    page.close.mockRejectedValueOnce(new Error("private close detail"));
    const { connector } = harness(page);

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPageCleanupError",
      code: "page-close-failed",
      message: "page-close-failed",
    });
  });

  it("treats a supported empty-result page as normal completion", async () => {
    const page = fakePage({ text: "暂无搜索结果" });
    const { connector } = harness(page);

    await expect(collect(connector)).resolves.toEqual([]);
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("does not read page content after navigation leaves official Douyin HTTPS", async () => {
    const page = fakePage({ url: "https://example.com/redirected" });
    const { connector } = harness(page);

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
    });
    expect(page.title).not.toHaveBeenCalled();
    expect(page.locator).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("pauses with a sanitized selector diagnostic when content structure drifts", async () => {
    const page = fakePage({ cards: [] });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => undefined,
    });

    const error = await collect(connector).then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(ConnectorPauseError);
    expect(error).toBeInstanceOf(DouyinSelectorDriftError);
    expect(error).toMatchObject({
      reason: "unsupported-page",
      diagnostic: "douyin-search-card-selector-missing",
    });
  });

  it("maps malformed card structure to a sanitized typed pause", async () => {
    const invalidCard = document.createElement("article");
    invalidCard.innerHTML = `
      <a data-field="video-link" href="https://example.com/video/123">video</a>
      <a data-field="author" href="/user/author-one">作者</a>
      <h2 data-field="title">标题</h2>
    `;
    const { connector } = harness(fakePage({ cards: [invalidCard] }));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
      diagnostic: "douyin-search-card-invalid",
    });
  });

  it("waits through BrowserPolicy before scrolling for additional cards", async () => {
    vi.useFakeTimers();
    try {
      const page = fakePage({ initialCardCount: 1 });
      const policy = new BrowserPolicy({ random: () => 0 });
      const { connector } = harness(page, policy);

      const collection = collect(connector);
      await vi.advanceTimersByTimeAsync(1_799);
      expect(page.evaluate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      await expect(collection).resolves.toHaveLength(2);
      expect(page.evaluate).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits a bounded poll for asynchronously rendered initial cards", async () => {
    const cards: Element[] = [];
    const [first] = fixtureCards();
    let polls = 0;
    const page = fakePage({ cards });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        if (polls === 1) cards.push(first!);
      },
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toMatchObject([{ platformVideoId: "7345678901234567890" }]);
    expect(polls).toBe(1);
  });

  it.each([1, 2])("waits for an official empty SPA shell to render content on poll %i", async (renderPoll) => {
    const cards: Element[] = [];
    const [first] = fixtureCards();
    let title = "";
    let text = "";
    let polls = 0;
    const page = fakePage({ cards, title: () => title, text: () => text });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        if (polls === renderPoll) {
          title = "咖啡 搜索结果";
          text = "咖啡 搜索 视频 作者 点赞 评论";
          cards.push(first!);
        }
      },
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toMatchObject([{ platformVideoId: "7345678901234567890" }]);
    expect(polls).toBe(renderPoll);
  });

  it("prioritizes verification when an official empty SPA shell changes during initial polling", async () => {
    let title = "";
    let text = "";
    let polls = 0;
    const page = fakePage({ cards: [], title: () => title, text: () => text });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        title = "安全验证";
        text = "请完成验证";
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "verification-required",
    });
    expect(polls).toBe(1);
  });

  it("pauses an explicitly unsupported official page without polling", async () => {
    let polls = 0;
    const page = fakePage({ title: "页面不存在", text: "当前页面暂不支持" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
    });
    expect(polls).toBe(0);
  });

  it("collects the captcha search term without treating its path segment as a challenge", async () => {
    const page = fakePage({
      url: "https://www.douyin.com/search/captcha",
      title: "CAPTCHA 搜索结果",
      text: "CAPTCHA 视频 作者 点赞 评论",
    });
    const { connector, sessionManager } = harness(page);

    await expect(collect(connector, {
      ...request,
      query: "captcha",
      hashtags: [],
    })).resolves.toHaveLength(2);
    expect(page.goto).toHaveBeenCalledWith("https://www.douyin.com/search/captcha", {
      waitUntil: "domcontentloaded",
    });
    expect(sessionManager.retainRecoveryPage).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("does not poll an explicitly unsupported initial page split by DOM whitespace", async () => {
    let polls = 0;
    const page = fakePage({ title: "UNSUPPORTED\n   PAGE", text: "" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
    });
    expect(polls).toBe(0);
  });

  it("does not poll a Chinese verification signal split between DOM nodes", async () => {
    let polls = 0;
    const page = fakePage({ title: "", text: "请 \n 完成\t验 证" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "verification-required",
    });
    expect(polls).toBe(0);
  });

  it.each([
    ["split Chinese verification wording", "安全", "验证技巧 搜索 视频 作者 点赞 1200"],
    ["split Chinese unsupported wording", "页面", "不存在完美方案 搜索 视频 作者"],
    ["plural unsupported pages wording", "", "UNSUPPORTED PAGES EXPLAINED 搜索 视频 作者"],
    ["embedded English verification wording", "", "REVERIFY YOU ARE HUMANIZED LANGUAGE 搜索 视频 作者"],
    ["Chinese verification-code tutorial", "验证码 搜索结果", "验证码 识别技巧 搜索 视频 作者 点赞"],
    ["how-to-solve captcha tutorial", "How to solve CAPTCHA tutorial/guide", "CAPTCHA tips 搜索 视频 作者 点赞"],
  ])("collects ordinary %s without polling or a typed pause", async (_caseName, title, text) => {
    let polls = 0;
    const page = fakePage({ title, text });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toMatchObject([{ platformVideoId: "7345678901234567890" }]);
    expect(polls).toBe(0);
  });

  it.each([
    ["请登录后继续浏览"],
    ["请先登录后继续"],
    ["扫码登录后继续"],
    ["登录后继续浏览"],
  ] as const)("pauses a complete Chinese login prompt without polling: %s", async (text) => {
    let polls = 0;
    const page = fakePage({ title: "", text });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "login-expired",
    });
    expect(polls).toBe(0);
  });

  it("pauses a complete Chinese verification prompt without polling", async () => {
    let polls = 0;
    const page = fakePage({ title: "", text: "请完成验证后继续" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "verification-required",
    });
    expect(polls).toBe(0);
  });

  it.each([
    ["verification topic continuation", "安全验证后续技巧 搜索 视频 作者"],
    ["verification prompt continuation", "请完成验证后续教程 搜索 视频 作者"],
  ] as const)("collects an ordinary %s without polling or a typed pause", async (_caseName, text) => {
    let polls = 0;
    const page = fakePage({ title: "", text });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toMatchObject([{ platformVideoId: "7345678901234567890" }]);
    expect(polls).toBe(0);
  });

  it("pauses an official empty SPA shell after the bounded initial window", async () => {
    let polls = 0;
    const page = fakePage({ cards: [], title: "", text: "" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
    });
    expect(polls).toBe(2);
  });

  it("aborts immediately while an official empty SPA shell is waiting for its next poll", async () => {
    const controller = new AbortController();
    const pendingPoll = deferred<void>();
    const pollStarted = deferred<void>();
    let polls = 0;
    const page = fakePage({ cards: [], title: "", text: "" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        pollStarted.resolve(undefined);
        return pendingPoll.promise;
      },
    });
    let observedFailure: unknown;
    const completion = collect(connector, request, controller.signal).then(
      () => undefined,
      (error: unknown) => {
        observedFailure = error;
      },
    );
    const phase = await Promise.race([
      pollStarted.promise.then(() => "polling" as const),
      completion.then(() => "settled-before-poll" as const),
    ]);

    controller.abort();
    await flushMicrotasks();
    const failureAtAbort = observedFailure;
    if (polls > 0) pendingPoll.reject(new Error("late initial poll failure"));
    await completion;

    expect(phase).toBe("polling");
    expect(failureAtAbort).toMatchObject({ name: "AbortError" });
    expect(polls).toBe(1);
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("hard-caps configured initial progress polls when no cards ever appear", async () => {
    let polls = 0;
    const page = fakePage({ cards: [] });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 999,
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      diagnostic: "douyin-search-card-selector-missing",
    });
    expect(polls).toBe(20);
  });

  it("pauses with a bounded diagnostic when only hidden placeholder cards remain", async () => {
    const [first] = fixtureCards();
    const hiddenPlaceholder = first!.cloneNode(true) as Element;
    hiddenPlaceholder.setAttribute("data-hidden", "true");
    let polls = 0;
    const page = fakePage({ cards: [hiddenPlaceholder] });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      diagnostic: "douyin-search-no-valid-card",
    });
    expect(polls).toBe(2);
  });

  it("polls after scrolling until an asynchronously appended unique card appears", async () => {
    const [first, second] = fixtureCards();
    const cards = [first!];
    let polls = 0;
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        if (polls === 1) cards.push(second!);
      },
    });

    const records = await collect(connector);

    expect(records.map((record) => record.platformVideoId)).toEqual([
      "7345678901234567890",
      "7345678901234567891",
    ]);
    expect(polls).toBe(1);
  });

  it("deduplicates repeated DOM cards without consuming the result limit", async () => {
    const [first, second] = fixtureCards();
    const page = fakePage({ cards: [first!, first!.cloneNode(true) as Element, second!] });
    const { connector } = harness(page);

    const records = await collect(connector);

    expect(records.map((record) => record.platformVideoId)).toEqual([
      "7345678901234567890",
      "7345678901234567891",
    ]);
  });

  it("deduplicates pinned and reordered cards before yielding a newly appended video", async () => {
    const [first, second] = fixtureCards();
    const cards = [first!];
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => {
        cards.splice(0, cards.length, first!.cloneNode(true) as Element, first!, second!);
      },
    });

    const records = await collect(connector);

    expect(records.map((record) => record.platformVideoId)).toEqual([
      "7345678901234567890",
      "7345678901234567891",
    ]);
  });

  it("stops after the request-related no-unique-progress bound even when duplicate DOM nodes keep growing", async () => {
    const [first] = fixtureCards();
    const cards = [first!];
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => {
        cards.push(first!.cloneNode(true) as Element);
      },
    });

    const records = await collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 3 },
    });

    expect(records.map((record) => record.platformVideoId)).toEqual(["7345678901234567890"]);
    expect(page._scrollCount()).toBe(2);
  });

  it("applies a hard scroll-advance cap even while unique videos continue appearing", async () => {
    const [first] = fixtureCards();
    const cards = [first!];
    let nextId = 7345678901234568000n;
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => {
        cards.push(cardWithVideoId(first!, String(nextId)));
        nextId += 1n;
      },
    });

    const records = await collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 50 },
    });

    expect(records).toHaveLength(21);
    expect(page._scrollCount()).toBe(20);
  });

  it("rechecks page state after scrolling before yielding cards left in the DOM", async () => {
    const page = fakePage({ textAfterScroll: "安全验证 请完成验证" });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 4 },
    })).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "verification-required",
    });
    expect(page._scrollCount()).toBe(1);
  });

  it("closes only the temporary page when the consumer returns early", async () => {
    const { connector, contextClose, page } = harness();
    const iterator = connector.search({ ...request, filters: { ...request.filters, perPlatformLimit: 3 } }, new AbortController().signal)
      [Symbol.asyncIterator]();

    await iterator.next();
    await iterator.return?.();

    expect(page.close).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
  });

  it("observes cancellation between yielded cards and cleans up the temporary page", async () => {
    const controller = new AbortController();
    const { connector, contextClose, page } = harness();
    const iterator = connector.search({ ...request, filters: { ...request.filters, perPlatformLimit: 3 } }, controller.signal)
      [Symbol.asyncIterator]();
    await iterator.next();

    controller.abort();

    await expect(iterator.next()).rejects.toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
  });

  it("rejects immediately when aborted during a deferred DOM read and handles the late rejection", async () => {
    const title = deferred<string>();
    const controller = new AbortController();
    const removeEventListener = vi.spyOn(controller.signal, "removeEventListener");
    const page = fakePage({ title: () => title.promise });
    const { connector, contextClose } = harness(page);
    let observedFailure: unknown;
    const completion = collect(connector, request, controller.signal).then(
      () => undefined,
      (error: unknown) => {
        observedFailure = error;
      },
    );
    await vi.waitFor(() => expect(page.title).toHaveBeenCalledOnce());

    controller.abort();
    await flushMicrotasks();
    const failureAtAbort = observedFailure;
    title.reject(new Error("late DOM failure"));
    await completion;

    expect(failureAtAbort).toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
    expect(removeEventListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("aborts pending context lookup immediately and handles its late rejection", async () => {
    const controller = new AbortController();
    const pendingContext = deferred<PersistentBrowserContext | null>();
    const { connector, sessionManager } = harness();
    sessionManager.getContext.mockImplementationOnce(() => pendingContext.promise);
    let observedFailure: unknown;
    const completion = collect(connector, request, controller.signal).then(
      () => undefined,
      (error: unknown) => { observedFailure = error; },
    );
    await flushMicrotasks();

    controller.abort();
    await flushMicrotasks();
    const failureAtAbort = observedFailure;
    pendingContext.reject(new Error("late context failure"));
    await completion;

    expect(failureAtAbort).toMatchObject({ name: "AbortError" });
  });

  it("aborts pending newPage immediately and closes a page that arrives late", async () => {
    const controller = new AbortController();
    const pendingPage = deferred<Page>();
    const latePage = fakePage();
    const { connector, context } = harness();
    context.newPage.mockImplementationOnce(() => pendingPage.promise);
    let observedFailure: unknown;
    const completion = collect(connector, request, controller.signal).then(
      () => undefined,
      (error: unknown) => { observedFailure = error; },
    );
    await flushMicrotasks();

    controller.abort();
    await flushMicrotasks();
    const failureAtAbort = observedFailure;
    pendingPage.resolve(latePage as unknown as Page);
    await completion;
    await flushMicrotasks();

    expect(failureAtAbort).toMatchObject({ name: "AbortError" });
    expect(latePage.close).toHaveBeenCalledOnce();
  });

  it("reports expired login when no authenticated context is available", async () => {
    const { connector, sessionManager } = harness();
    sessionManager.getContext.mockResolvedValueOnce(null);

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "login-expired",
    });
  });

  it("fails closed when a legacy authenticated context cannot create a temporary page", async () => {
    const { connector, sessionManager } = harness();
    sessionManager.getContext.mockResolvedValueOnce({
      close: vi.fn(async () => undefined),
      openLoginPage: vi.fn(async () => undefined),
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
    });
  });
});
