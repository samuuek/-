import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import { BrowserPolicy, ConnectorPauseError } from "../../../electron/browser/browser-policy";
import type { AccountStatus, PersistentBrowserContext } from "../../../electron/browser/session-manager";
import { classifySearchMatch } from "../../services/search-service";
import type { SearchRequest } from "../platform-connector";
import {
  XiaohongshuConnector,
  XiaohongshuSelectorDriftError,
  xiaohongshuVideoStableKey,
} from "./xiaohongshu-connector";

const request: SearchRequest = {
  query: "咖啡",
  hashtags: ["#手冲咖啡"],
  filters: {
    platforms: ["xiaohongshu"],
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
  const fixturePath = path.resolve("tests/fixtures/xiaohongshu/search-results.html");
  const document = new DOMParser().parseFromString(readFileSync(fixturePath, "utf8"), "text/html");
  return [...document.querySelectorAll('[data-testid="note-item"]')];
}

function cardWithNoteId(card: Element, noteId: string): Element {
  const clone = card.cloneNode(true) as Element;
  clone.querySelector('[data-field="note-link"]')?.setAttribute("href", `/explore/${noteId}`);
  return clone;
}

function skeletonVideoCard(): Element {
  const [first] = fixtureCards();
  const skeleton = first!.cloneNode(true) as Element;
  skeleton.querySelector('[data-field="note-link"]')?.remove();
  skeleton.querySelector('[data-field="author"]')?.remove();
  skeleton.querySelector('[data-field="title"]')?.remove();
  return skeleton;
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
    url: () => resolve(options.url, "https://www.xiaohongshu.com/search_result?keyword=coffee"),
    title: vi.fn(async () => resolve(options.title, "咖啡 搜索结果")),
    locator: vi.fn((selector: string) => {
      if (selector === "body") {
        return {
          innerText: vi.fn(async () => scrollCount > 0 && options.textAfterScroll !== undefined
            ? options.textAfterScroll
            : resolve(options.text, "咖啡 搜索 笔记 作者 点赞 评论 收藏")),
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
  const connector = new XiaohongshuConnector({
    sessionManager,
    browserPolicy: policy,
    now: () => new Date("2026-08-16T10:00:00.000Z"),
    ...connectorOptions,
  });
  return { connector, context, contextClose, page, sessionManager };
}

async function collect(
  connector: XiaohongshuConnector,
  searchRequest = request,
  signal = new AbortController().signal,
) {
  const records = [];
  for await (const record of connector.search(searchRequest, signal)) records.push(record);
  return records;
}

describe("XiaohongshuConnector", () => {
  it("prefers note ID and falls back to canonical URL for duplicate identity", () => {
    const record = {
      platform: "xiaohongshu" as const,
      platformVideoId: "64f1234567890abcdeffedc1",
      canonicalUrl: "https://www.xiaohongshu.com/explore/64f1234567890abcdeffedc1",
    };

    expect(xiaohongshuVideoStableKey(record)).toBe("id:64f1234567890abcdeffedc1");
    expect(xiaohongshuVideoStableKey({ ...record, canonicalUrl: "https://www.xiaohongshu.com/explore/other" }))
      .toBe("id:64f1234567890abcdeffedc1");
    expect(xiaohongshuVideoStableKey({ ...record, platformVideoId: null })).toBe(
      "url:https://www.xiaohongshu.com/explore/64f1234567890abcdeffedc1",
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

  it("uses an official encoded search URL, preserves visible video order, and closes only its page", async () => {
    const { connector, context, contextClose, page } = harness();

    const records = await collect(connector);

    expect(page.goto).toHaveBeenCalledWith(
      "https://www.xiaohongshu.com/search_result?keyword=%E5%92%96%E5%95%A1%20%23%E6%89%8B%E5%86%B2%E5%92%96%E5%95%A1",
      { waitUntil: "domcontentloaded" },
    );
    expect(records.map((record) => record.platformVideoId)).toEqual([
      "64f1234567890abcdeffedc1",
      "64f1234567890abcdeffedc3",
    ]);
    expect(context.newPage).toHaveBeenCalledOnce();
    expect(page.close).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
  });

  it("produces exact query, hashtag, and recommendation records for SearchService classification", async () => {
    const { connector } = harness();
    const records = await collect(connector);

    expect(classifySearchMatch(records[0]!, request)).toEqual({
      matchType: "direct-topic",
      matchedTerms: ["咖啡", "#咖啡", "#手冲咖啡"],
    });
    expect(classifySearchMatch(records[0]!, { ...request, query: "" })).toEqual({
      matchType: "hashtag",
      matchedTerms: ["#手冲咖啡"],
    });
    expect(classifySearchMatch(records[1]!, request)).toEqual({ matchType: "related", matchedTerms: [] });
  });

  it("uses restart cursor keys to skip replayed notes and collect only the remaining limit", async () => {
    const page = fakePage();
    const { connector } = harness(page);

    const records = [];
    for await (const record of connector.search(request, new AbortController().signal, {
      platform: "xiaohongshu",
      uniqueScanned: 1,
      uniqueMatched: 1,
      seenKeys: ["id:64f1234567890abcdeffedc1"],
    })) records.push(record);

    expect(records.map((record) => record.platformVideoId)).toEqual(["64f1234567890abcdeffedc3"]);
  });

  it("advances past an all-seen first screen and yields a newly revealed video note", async () => {
    const [first, , second] = fixtureCards();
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
      platform: "xiaohongshu",
      uniqueScanned: 1,
      uniqueMatched: 1,
      seenKeys: ["id:64f1234567890abcdeffedc1"],
    })) records.push(record);

    expect(records.map((record) => record.platformVideoId)).toEqual(["64f1234567890abcdeffedc3"]);
    expect(page._scrollCount()).toBe(1);
  });

  it("traverses a 49-note replay prefix for more than two scrolls before yielding the final video", async () => {
    const [template] = fixtureCards();
    const ids = Array.from(
      { length: 50 },
      (_, index) => `64f1234567890abcde${index.toString(16).padStart(6, "0")}`,
    );
    const page = fakePage({
      cards: ids.map((id) => cardWithNoteId(template!, id)),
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
      platform: "xiaohongshu",
      uniqueScanned: 49,
      uniqueMatched: 49,
      seenKeys: ids.slice(0, 49).map((id) => `id:${id}`),
    })) records.push(record);

    expect(records.map((record) => record.platformVideoId)).toEqual([ids[49]]);
    expect(page._scrollCount()).toBe(4);
  });

  it("ends a fully replayed note set normally after a bounded number of no-progress scrolls", async () => {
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
      platform: "xiaohongshu",
      uniqueScanned: 1,
      uniqueMatched: 1,
      seenKeys: ["id:64f1234567890abcdeffedc1"],
    })) records.push(record);

    expect(records).toEqual([]);
    expect(page._scrollCount()).toBe(2);
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("skips explicit image/text notes and unknown notes without visible video evidence", async () => {
    const [video, image, evidenceVideo] = fixtureCards();
    const text = evidenceVideo!.cloneNode(true) as Element;
    text.setAttribute("data-content-type", "text");
    text.querySelector("video")?.remove();
    const unknown = cardWithNoteId(evidenceVideo!, "64f1234567890abcdeffedc4");
    unknown.removeAttribute("data-content-type");
    unknown.querySelector("video")?.remove();
    const { connector } = harness(fakePage({ cards: [image!, text, unknown, video!, evidenceVideo!] }));

    const records = await collect(connector);

    expect(records.map((record) => record.platformVideoId)).toEqual([
      "64f1234567890abcdeffedc1",
      "64f1234567890abcdeffedc3",
    ]);
    expect(records.every((record) => record.contentType === "video")).toBe(true);
  });

  it("uses an explicit non-video first screen as traversal progress and finds a video after scrolling", async () => {
    const [video, image] = fixtureCards();
    const page = fakePage({ cards: [image!, video!], initialCardCount: 1 });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      initialPollAttempts: 1,
      postAdvancePollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    const records = await collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    });

    expect(records.map((record) => record.platformVideoId)).toEqual(["64f1234567890abcdeffedc1"]);
    expect(records.every((record) => record.contentType === "video")).toBe(true);
    expect(page._scrollCount()).toBe(1);
  });

  it("ends an all-non-video feed normally after bounded no-progress scrolling", async () => {
    const [, image] = fixtureCards();
    const page = fakePage({ cards: [image!] });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      initialPollAttempts: 1,
      postAdvancePollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toEqual([]);
    expect(page._scrollCount()).toBe(2);
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("keeps a malformed video card on the fixed selector-drift path", async () => {
    const [video] = fixtureCards();
    const malformed = video!.cloneNode(true) as Element;
    malformed.querySelector('[data-field="note-link"]')?.remove();
    const page = fakePage({ cards: [malformed] });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
      diagnostic: "xiaohongshu-search-no-valid-card",
    });
    expect(page._scrollCount()).toBe(0);
  });

  it("skips an explicit non-video placeholder before validating video-only fields", async () => {
    const [video, image, evidenceVideo] = fixtureCards();
    const incompleteImage = image!.cloneNode(true) as Element;
    incompleteImage.querySelector('[data-field="note-link"]')?.setAttribute("href", "https://example.com/not-a-note");
    incompleteImage.querySelector('[data-field="author"]')?.remove();
    incompleteImage.querySelector('[data-field="title"]')?.remove();
    const { connector } = harness(fakePage({ cards: [incompleteImage, video!, evidenceVideo!] }));

    await expect(collect(connector)).resolves.toMatchObject([
      { platformVideoId: "64f1234567890abcdeffedc1" },
      { platformVideoId: "64f1234567890abcdeffedc3" },
    ]);
  });

  it.each([
    ["logged-out", { title: "登录", text: "请登录后继续浏览", url: "https://www.xiaohongshu.com/login" }, "login-expired", true],
    ["verification", { title: "安全验证", text: "请完成验证", url: "https://www.xiaohongshu.com/verify" }, "verification-required", true],
    ["unsupported", { title: "页面升级中", text: "当前页面暂不支持", url: "https://www.xiaohongshu.com/unsupported" }, "unsupported-page", false],
  ] as const)("maps a %s page to a typed connector pause", async (_name, pageOptions, reason, retained) => {
    const { connector, page, sessionManager } = harness(fakePage(pageOptions));

    await expect(collect(connector)).rejects.toMatchObject({ name: "ConnectorPauseError", reason });
    if (retained) {
      expect(sessionManager.retainRecoveryPage).toHaveBeenCalledWith("xiaohongshu", page);
      expect(page.close).not.toHaveBeenCalled();
    } else {
      expect(sessionManager.retainRecoveryPage).not.toHaveBeenCalled();
      expect(page.close).toHaveBeenCalledOnce();
    }
  });

  it("collects an ordinary captcha tutorial without treating it as a verification challenge", async () => {
    let polls = 0;
    const page = fakePage({
      title: "CAPTCHA tutorial search results",
      text: "CAPTCHA recognition tutorial 搜索 笔记 作者 点赞",
    });
    const { connector, sessionManager } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      pollForProgress: async () => { polls += 1; },
    });

    await expect(collect(connector)).resolves.toHaveLength(2);
    expect(polls).toBe(0);
    expect(sessionManager.retainRecoveryPage).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("collects a how-to-solve captcha guide without treating it as a verification challenge", async () => {
    let polls = 0;
    const page = fakePage({
      title: "How to solve CAPTCHA tutorial/guide",
      text: "CAPTCHA tips 搜索 笔记 作者 点赞",
    });
    const { connector, sessionManager } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      pollForProgress: async () => { polls += 1; },
    });

    await expect(collect(connector)).resolves.toHaveLength(2);
    expect(polls).toBe(0);
    expect(sessionManager.retainRecoveryPage).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("preserves a typed page-state pause when temporary page cleanup also fails", async () => {
    const page = fakePage({ title: "安全验证", text: "请完成验证" });
    page.close.mockRejectedValueOnce(new Error("temporary page close failed"));
    const { connector } = harness(page);

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "verification-required",
    });
  });

  it("removes the Xiaohongshu search query and hash from recovery metadata", async () => {
    const page = fakePage({
      url: "https://www.xiaohongshu.com/search_result?keyword=%E7%A7%81%E5%AF%86%E8%AF%8D&source=private#token",
      title: "安全验证",
      text: "请完成验证",
    });
    const { connector } = harness(page);

    await expect(collect(connector)).rejects.toMatchObject({
      reason: "verification-required",
      metadata: {
        platform: "xiaohongshu",
        diagnostic: "xiaohongshu-verification-required",
        pageUrl: "https://www.xiaohongshu.com/search_result",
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

  it("reports a fixed cleanup timeout after otherwise normal completion", async () => {
    vi.useFakeTimers();
    try {
      const closeGate = deferred<undefined>();
      const page = fakePage({ text: "暂无搜索结果" });
      page.close.mockImplementationOnce(() => closeGate.promise);
      const { connector } = harness(page);
      let observedFailure: unknown;
      const completion = collect(connector).then(
        () => undefined,
        (error: unknown) => { observedFailure = error; },
      );
      await flushMicrotasks();

      await vi.advanceTimersByTimeAsync(2_000);
      await flushMicrotasks();
      const failureAtTimeout = observedFailure;
      closeGate.resolve(undefined);
      await completion;

      expect(failureAtTimeout).toMatchObject({
        name: "ConnectorPageCleanupError",
        code: "page-close-timeout",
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

  it("does not read page content after navigation leaves official Xiaohongshu HTTPS", async () => {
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

  it("pauses with a fixed selector diagnostic when content structure drifts", async () => {
    const page = fakePage({ cards: [] });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => undefined,
    });

    const error = await collect(connector).then(() => null, (failure: unknown) => failure);

    expect(error).toBeInstanceOf(ConnectorPauseError);
    expect(error).toBeInstanceOf(XiaohongshuSelectorDriftError);
    expect(error).toMatchObject({
      reason: "unsupported-page",
      diagnostic: "xiaohongshu-search-card-selector-missing",
    });
    expect(String(error)).not.toContain("咖啡");
  });

  it("waits the bounded initial budget before mapping a malformed video card to no valid card", async () => {
    const [first] = fixtureCards();
    const invalid = first!.cloneNode(true) as Element;
    invalid.querySelector('[data-field="note-link"]')?.setAttribute("href", "https://example.com/explore/123");
    let polls = 0;
    const { connector } = harness(fakePage({ cards: [invalid] }), new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => { polls += 1; },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      name: "ConnectorPauseError",
      reason: "unsupported-page",
      diagnostic: "xiaohongshu-search-no-valid-card",
    });
    expect(polls).toBe(2);
  });

  it("waits through BrowserPolicy before advancing for additional cards", async () => {
    vi.useFakeTimers();
    try {
      const page = fakePage({ initialCardCount: 1 });
      const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }));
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
    })).resolves.toMatchObject([{ platformVideoId: "64f1234567890abcdeffedc1" }]);
    expect(polls).toBe(1);
  });

  it("uses the bounded initial budget while a skeleton card hydrates into a valid video", async () => {
    const [first] = fixtureCards();
    const cards = [skeletonVideoCard()];
    let polls = 0;
    const { connector } = harness(fakePage({ cards }), new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        cards[0] = first!;
      },
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toMatchObject([{ platformVideoId: "64f1234567890abcdeffedc1" }]);
    expect(polls).toBe(1);
  });

  it("skips a skeleton and yields a later valid video from the same visible batch", async () => {
    const [first] = fixtureCards();
    const { connector } = harness(fakePage({ cards: [skeletonVideoCard(), first!] }));

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toMatchObject([{ platformVideoId: "64f1234567890abcdeffedc1" }]);
  });

  it("waits the bounded initial budget before diagnosing a permanent skeleton as no valid card", async () => {
    let polls = 0;
    const { connector } = harness(fakePage({ cards: [skeletonVideoCard()] }), new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => { polls += 1; },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      reason: "unsupported-page",
      diagnostic: "xiaohongshu-search-no-valid-card",
    });
    expect(polls).toBe(2);
  });

  it("retains the invalid-card observation when a virtualized skeleton disappears", async () => {
    const cards = [skeletonVideoCard()];
    let polls = 0;
    const { connector } = harness(fakePage({ cards }), new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        cards.splice(0, cards.length);
      },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      reason: "unsupported-page",
      diagnostic: "xiaohongshu-search-no-valid-card",
    });
    expect(polls).toBe(2);
  });

  it.each([1, 2])("hydrates an official empty SPA shell on poll %i", async (renderPoll) => {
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
          text = "咖啡 搜索 笔记 作者 点赞 评论";
          cards.push(first!);
        }
      },
    });

    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 1 },
    })).resolves.toMatchObject([{ platformVideoId: "64f1234567890abcdeffedc1" }]);
    expect(polls).toBe(renderPoll);
  });

  it("prioritizes verification when an empty SPA shell changes during hydration", async () => {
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

    await expect(collect(connector)).rejects.toMatchObject({ reason: "verification-required" });
    expect(polls).toBe(1);
  });

  it("does not poll an explicitly unsupported initial page", async () => {
    let polls = 0;
    const page = fakePage({ title: "页面不存在", text: "当前页面暂不支持" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => { polls += 1; },
    });

    await expect(collect(connector)).rejects.toMatchObject({ reason: "unsupported-page" });
    expect(polls).toBe(0);
  });

  it("stops an official empty SPA shell at the bounded initial limit", async () => {
    let polls = 0;
    const page = fakePage({ cards: [], title: "", text: "" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => { polls += 1; },
    });

    await expect(collect(connector)).rejects.toMatchObject({ reason: "unsupported-page" });
    expect(polls).toBe(2);
  });

  it("hard-caps configured initial polls and diagnoses hidden placeholders", async () => {
    const [first] = fixtureCards();
    const hidden = first!.cloneNode(true) as Element;
    hidden.setAttribute("data-hidden", "true");
    let polls = 0;
    const { connector } = harness(fakePage({ cards: [hidden] }), new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 999,
      pollForProgress: async () => { polls += 1; },
    });

    await expect(collect(connector)).rejects.toMatchObject({
      diagnostic: "xiaohongshu-search-no-valid-card",
    });
    expect(polls).toBe(20);
  });

  it("polls after advancing until an asynchronously appended unique video appears", async () => {
    const [first, , third] = fixtureCards();
    const cards = [first!];
    let polls = 0;
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => {
        polls += 1;
        if (polls === 1) cards.push(third!);
      },
    });

    const records = await collect(connector);

    expect(records.map((record) => record.platformVideoId)).toEqual([
      "64f1234567890abcdeffedc1",
      "64f1234567890abcdeffedc3",
    ]);
    expect(polls).toBe(1);
  });

  it("deduplicates repeated and reordered notes without consuming the unique limit", async () => {
    const [first, , third] = fixtureCards();
    const cards = [first!, first!.cloneNode(true) as Element];
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => {
        cards.splice(0, cards.length, first!.cloneNode(true) as Element, first!, third!);
      },
    });

    const records = await collect(connector);

    expect(records.map((record) => record.platformVideoId)).toEqual([
      "64f1234567890abcdeffedc1",
      "64f1234567890abcdeffedc3",
    ]);
  });

  it("stops at the no-unique-progress bound while duplicate nodes keep growing", async () => {
    const [first] = fixtureCards();
    const cards = [first!];
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => { cards.push(first!.cloneNode(true) as Element); },
    });

    const records = await collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 3 },
    });

    expect(records.map((record) => record.platformVideoId)).toEqual(["64f1234567890abcdeffedc1"]);
    expect(page._scrollCount()).toBe(2);
  });

  it("treats a post-advance skeleton as bounded no-unique progress", async () => {
    const [first] = fixtureCards();
    const page = fakePage({ cards: [first!, skeletonVideoCard()], initialCardCount: 1 });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 1,
      pollForProgress: async () => undefined,
    });

    const records = await collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 2 },
    });

    expect(records.map((record) => record.platformVideoId)).toEqual(["64f1234567890abcdeffedc1"]);
    expect(page._scrollCount()).toBe(2);
  });

  it("applies a hard advance cap even while unique videos keep appearing", async () => {
    const [first] = fixtureCards();
    const cards = [first!];
    let nextId = 1000;
    const page = fakePage({ cards });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, {
      postAdvancePollAttempts: 2,
      pollForProgress: async () => {
        cards.push(cardWithNoteId(first!, `64f1234567890abcde${nextId}`));
        nextId += 1;
      },
    });

    const records = await collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 50 },
    });

    expect(records).toHaveLength(21);
    expect(page._scrollCount()).toBe(20);
  });

  it.each([
    ["安全验证 请完成验证", "verification-required"],
    ["请登录后继续浏览", "login-expired"],
    ["当前页面暂不支持", "unsupported-page"],
  ] as const)("rechecks %s after every advance", async (textAfterScroll, reason) => {
    const page = fakePage({ initialCardCount: 1, textAfterScroll });
    const policy = new BrowserPolicy({ random: () => 0 });
    vi.spyOn(policy, "waitBeforeNext").mockResolvedValue(1_800);
    const { connector } = harness(page, policy, { postAdvancePollAttempts: 1 });

    await expect(collect(connector)).rejects.toMatchObject({ reason });
    expect(page._scrollCount()).toBe(1);
  });

  it("closes only the temporary page when the consumer returns early", async () => {
    const { connector, contextClose, page } = harness();
    const iterator = connector.search(request, new AbortController().signal)[Symbol.asyncIterator]();

    await iterator.next();
    await iterator.return?.();

    expect(page.close).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
  });

  it("observes abort between yielded cards and cleans up only the temporary page", async () => {
    const controller = new AbortController();
    const { connector, contextClose, page } = harness();
    const iterator = connector.search(request, controller.signal)[Symbol.asyncIterator]();
    await iterator.next();

    controller.abort();

    await expect(iterator.next()).rejects.toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
  });

  it("preserves abort when temporary-page cleanup also fails", async () => {
    const controller = new AbortController();
    const page = fakePage();
    page.close.mockRejectedValueOnce(new Error("private close detail"));
    const { connector } = harness(page);
    const iterator = connector.search(request, controller.signal)[Symbol.asyncIterator]();
    await iterator.next();

    controller.abort();

    await expect(iterator.next()).rejects.toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("rejects immediately during a deferred DOM read and handles the late rejection", async () => {
    const title = deferred<string>();
    const controller = new AbortController();
    const page = fakePage({ title: () => title.promise });
    const { connector, contextClose } = harness(page);
    let observedFailure: unknown;
    const completion = collect(connector, request, controller.signal).then(
      () => undefined,
      (error: unknown) => { observedFailure = error; },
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

  it("aborts an in-flight hydration poll and ignores its late rejection", async () => {
    const controller = new AbortController();
    const pendingPoll = deferred<void>();
    const pollStarted = deferred<void>();
    const page = fakePage({ cards: [], title: "", text: "" });
    const { connector } = harness(page, new BrowserPolicy({ random: () => 0 }), {
      initialPollAttempts: 2,
      pollForProgress: async () => {
        pollStarted.resolve(undefined);
        return pendingPoll.promise;
      },
    });
    let observedFailure: unknown;
    const completion = collect(connector, request, controller.signal).then(
      () => undefined,
      (error: unknown) => { observedFailure = error; },
    );
    await pollStarted.promise;

    controller.abort();
    await flushMicrotasks();
    const failureAtAbort = observedFailure;
    pendingPoll.reject(new Error("late poll failure"));
    await completion;

    expect(failureAtAbort).toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("reports expired login when no authenticated context is available", async () => {
    const { connector, sessionManager } = harness();
    sessionManager.getContext.mockResolvedValueOnce(null);

    await expect(collect(connector)).rejects.toMatchObject({ reason: "login-expired" });
  });

  it("fails closed when an authenticated context cannot create a temporary page", async () => {
    const { connector, sessionManager } = harness();
    sessionManager.getContext.mockResolvedValueOnce({
      close: vi.fn(async () => undefined),
      openLoginPage: vi.fn(async () => undefined),
    });

    await expect(collect(connector)).rejects.toMatchObject({ reason: "unsupported-page" });
  });

  it("rejects invalid limits and avoids creating a page for a zero limit", async () => {
    const { connector, sessionManager } = harness();
    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: -1 },
    })).rejects.toBeInstanceOf(RangeError);
    await expect(collect(connector, {
      ...request,
      filters: { ...request.filters, perPlatformLimit: 0 },
    })).resolves.toEqual([]);
    expect(sessionManager.getContext).not.toHaveBeenCalled();
  });
});
