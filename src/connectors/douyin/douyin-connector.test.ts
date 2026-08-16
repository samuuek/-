import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import { BrowserPolicy, ConnectorPauseError } from "../../../electron/browser/browser-policy";
import type { AccountStatus, PersistentBrowserContext } from "../../../electron/browser/session-manager";
import type { SearchRequest } from "../platform-connector";
import { DouyinConnector, DouyinSelectorDriftError } from "./douyin-connector";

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

function fixtureCards(): Element[] {
  const fixturePath = path.resolve("tests/fixtures/douyin/search-results.html");
  const document = new DOMParser().parseFromString(readFileSync(fixturePath, "utf8"), "text/html");
  return [...document.querySelectorAll('[data-e2e="search-result-card"]')];
}

interface FakePageOptions {
  url?: string;
  title?: string;
  text?: string;
  cards?: Element[];
  initialCardCount?: number;
}

function fakePage(options: FakePageOptions = {}) {
  const cards = options.cards ?? fixtureCards();
  let availableCards = options.initialCardCount ?? cards.length;
  const close = vi.fn(async () => undefined);
  const goto = vi.fn(async () => undefined);
  const scroll = vi.fn(async () => {
    availableCards = cards.length;
  });
  return {
    goto,
    url: () => options.url ?? "https://www.douyin.com/search/coffee",
    title: vi.fn(async () => options.title ?? "咖啡 搜索结果"),
    locator: vi.fn((selector: string) => {
      if (selector === "body") {
        return { innerText: vi.fn(async () => options.text ?? "咖啡 搜索 视频 作者 点赞 评论") };
      }
      return {
        count: vi.fn(async () => availableCards),
        nth: (index: number) => ({
          isVisible: vi.fn(async () => true),
          evaluate: vi.fn(async (reader: (element: Element) => unknown) => reader(cards[index]!)),
        }),
      };
    }),
    evaluate: scroll,
    close,
    _scroll: scroll,
  };
}

function harness(page = fakePage(), policy = new BrowserPolicy({ random: () => 0 })) {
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
  };
  const connector = new DouyinConnector({
    sessionManager,
    browserPolicy: policy,
    now: () => new Date("2026-08-16T10:00:00.000Z"),
  });
  return { connector, context, contextClose, page, sessionManager };
}

async function collect(connector: DouyinConnector, searchRequest = request, signal = new AbortController().signal) {
  const records = [];
  for await (const record of connector.search(searchRequest, signal)) records.push(record);
  return records;
}

describe("DouyinConnector", () => {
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
    ["logged-out", { title: "登录", text: "请登录后继续浏览", url: "https://www.douyin.com/login" }, "login-expired"],
    ["verification", { title: "安全验证", text: "请完成验证", url: "https://www.douyin.com/verify" }, "verification-required"],
    ["unsupported", { title: "页面升级中", text: "当前页面暂不支持", url: "https://www.douyin.com/unsupported" }, "unsupported-page"],
  ] as const)("maps a %s page to a typed connector pause", async (_name, pageOptions, reason) => {
    const { connector, page } = harness(fakePage(pageOptions));

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason,
    });
    expect(page.close).toHaveBeenCalledOnce();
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
    const { connector } = harness(page);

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
