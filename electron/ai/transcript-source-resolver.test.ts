import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectAnalysisPageInspection,
  collectVisiblePageEvidence,
  TranscriptSourceResolverImpl,
} from "./transcript-source-resolver";
import { qualifyingVideo } from "../../tests/fixtures/videos";

const xiaohongshuVideo = {
  ...qualifyingVideo,
  platform: "xiaohongshu" as const,
  platformVideoId: "note-001",
  canonicalUrl: "https://www.xiaohongshu.com/explore/note-001",
  authorUrl: "https://www.xiaohongshu.com/user/profile/author-001",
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

function observeCompletion(promise: Promise<unknown>): () => "fulfilled" | "aborted" | "rejected" | "pending" {
  let state: "fulfilled" | "aborted" | "rejected" | "pending" = "pending";
  void promise.then(
    () => { state = "fulfilled"; },
    (error: unknown) => { state = (error as { name?: unknown }).name === "AbortError" ? "aborted" : "rejected"; },
  );
  return () => state;
}

function visible(element: Element, width = 640, height = 360) {
  Object.defineProperty(element, "checkVisibility", { configurable: true, value: () => true });
  Object.defineProperty(element, "getBoundingClientRect", { configurable: true, value: () => ({ width, height }) });
}

type InspectionInput = { platform: "douyin" | "xiaohongshu" };

function evaluatedPageResult<T>(callback: (input: InspectionInput) => T, input: InspectionInput, url: string): T {
  const result = callback(input);
  return typeof result === "object" && result !== null && "evidence" in result
    ? { ...result, url, title: "公开视频" } as T
    : result;
}

function pageHarness(finalUrl = qualifyingVideo.canonicalUrl) {
  const page = {
    goto: vi.fn(async () => undefined), url: vi.fn(() => finalUrl), title: vi.fn(async () => "公开视频"),
    evaluate: vi.fn(async (callback: (input: InspectionInput) => unknown, input: InspectionInput) => evaluatedPageResult(callback, input, page.url())), close: vi.fn(async () => undefined),
  };
  const context = { close: async () => undefined, openLoginPage: async () => undefined, newPage: async () => page as never };
  return { page, sessionManager: { getContext: vi.fn(async () => context) } };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("collectVisiblePageEvidence", () => {
  it("accepts Douyin body evidence only from the Douyin profile", () => {
    document.body.innerHTML = `<section class="video-info-detail">抖音公开视频详情正文。</section><section class="note-content">小红书样式评论。</section>`;
    for (const element of document.querySelectorAll("section")) visible(element);

    expect(collectVisiblePageEvidence(document, "douyin")).toMatchObject({ body: "抖音公开视频详情正文。" });
    expect(collectVisiblePageEvidence(document, "xiaohongshu")).toMatchObject({ body: "小红书样式评论。" });
  });

  it("accepts Xiaohongshu body evidence only from the Xiaohongshu profile", () => {
    document.body.innerHTML = `<section data-testid="note-content">小红书公开视频详情正文。</section><section class="video-info-detail">抖音样式推荐。</section>`;
    for (const element of document.querySelectorAll("section")) visible(element);

    expect(collectVisiblePageEvidence(document, "xiaohongshu")).toMatchObject({ body: "小红书公开视频详情正文。" });
    expect(collectVisiblePageEvidence(document, "douyin")).toMatchObject({ body: "抖音样式推荐。" });
  });

  it("ignores hidden/zero-area text and accepts only visible caption, body, and video", () => {
    document.body.innerHTML = `<main style="display:none"><p data-testid="video-caption">HIDDEN SECRET</p></main><section data-testid="note-content">VISIBLE BODY</section><video></video>`;
    const body = document.querySelector("[data-testid=note-content]")!; const video = document.querySelector("video")!;
    visible(body); visible(video);
    expect(collectVisiblePageEvidence(document, "xiaohongshu")).toEqual({ caption: null, body: "VISIBLE BODY", hasVisibleVideo: true });
    Object.defineProperty(body, "getBoundingClientRect", { configurable: true, value: () => ({ width: 0, height: 0 }) });
    expect(collectVisiblePageEvidence(document, "xiaohongshu").body).toBeNull();
  });

  it("collects Xiaohongshu's visible detail body selector", () => {
    document.body.innerHTML = `<section class="note-content">小红书公开视频详情正文，包含完整可见内容。</section>`;
    visible(document.querySelector("section")!);
    expect(collectVisiblePageEvidence(document, "xiaohongshu").body).toBe("小红书公开视频详情正文，包含完整可见内容。");
  });

  it.each([
    ["missing", {}],
    ["unknown", { platform: null }],
    ["future", { platform: "kuaishou" }],
  ])("fails closed instead of defaulting to Xiaohongshu for a %s runtime platform", (_name, input) => {
    document.body.innerHTML = `
      <div data-testid="video-caption">不应信任的小红书字幕。</div>
      <section data-testid="note-content">不应信任的小红书正文。</section>
      <video></video>
    `;
    for (const element of document.querySelectorAll("div,section,video")) visible(element);

    expect(collectAnalysisPageInspection(input as never, document, "", "").evidence).toEqual({
      caption: null,
      body: null,
      hasVisibleVideo: false,
    });
  });
});

describe("TranscriptSourceResolverImpl", () => {
  it("aborts a pending session lookup immediately and consumes its late rejection", async () => {
    const pendingContext = deferred<null>();
    const sessionManager = { getContext: vi.fn(() => pendingContext.promise) };
    const controller = new AbortController();
    const resolution = new TranscriptSourceResolverImpl({ sessionManager, pageOperationTimeoutMs: 100 })
      .resolve(qualifyingVideo, controller.signal, { allowLocalAudio: false });
    const resolutionState = observeCompletion(resolution);
    await flushMicrotasks();

    controller.abort();
    await flushMicrotasks();
    const state = resolutionState();
    pendingContext.reject(new Error("late session lookup failure"));
    await flushMicrotasks();

    expect(state).toBe("aborted");
  });

  it("bounds a pending session lookup and fails closed", async () => {
    vi.useFakeTimers();
    try {
      const pendingContext = deferred<null>();
      const sessionManager = { getContext: vi.fn(() => pendingContext.promise) };
      const resolution = new TranscriptSourceResolverImpl({ sessionManager, pageOperationTimeoutMs: 50 })
        .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
      const resolutionState = observeCompletion(resolution);
      await flushMicrotasks();

      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();
      const state = resolutionState();
      pendingContext.reject(new Error("late bounded session failure"));
      await flushMicrotasks();

      expect(state).toBe("fulfilled");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a pending newPage immediately and closes the page when it arrives late", async () => {
    const pendingPage = deferred<ReturnType<typeof pageHarness>["page"]>();
    const late = pageHarness();
    const context = {
      close: async () => undefined,
      openLoginPage: async () => undefined,
      newPage: vi.fn(() => pendingPage.promise as never),
    };
    const sessionManager = { getContext: vi.fn(async () => context) };
    const controller = new AbortController();
    const resolution = new TranscriptSourceResolverImpl({
      sessionManager,
      pageOperationTimeoutMs: 100,
      pageCleanupTimeoutMs: 50,
    }).resolve(qualifyingVideo, controller.signal, { allowLocalAudio: false });
    const resolutionState = observeCompletion(resolution);
    await flushMicrotasks();
    expect(context.newPage).toHaveBeenCalledOnce();

    controller.abort();
    await flushMicrotasks();
    const state = resolutionState();
    pendingPage.resolve(late.page);
    await flushMicrotasks();

    expect(state).toBe("aborted");
    expect(late.page.close).toHaveBeenCalledOnce();
    expect(late.page.goto).not.toHaveBeenCalled();
  });

  it("bounds a stuck page close on the ordinary resolver path", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<section class="video-info-detail">页面中可见的公开视频正文。</section>`;
      visible(document.querySelector("section")!);
      const { page, sessionManager } = pageHarness();
      page.close.mockImplementation(() => new Promise<undefined>(() => undefined));
      const resolution = new TranscriptSourceResolverImpl({ sessionManager, pageCleanupTimeoutMs: 50 })
        .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
      const resolutionState = observeCompletion(resolution);
      await flushMicrotasks(30);
      expect(page.close).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();

      expect(resolutionState()).toBe("fulfilled");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a stuck page close owned by the returned audio source", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<article>页面中可见的公开视频正文。</article><video></video>`;
      for (const element of document.querySelectorAll("article,video")) visible(element);
      const { page, sessionManager } = pageHarness();
      page.close.mockImplementation(() => new Promise<undefined>(() => undefined));
      const source = await new TranscriptSourceResolverImpl({ sessionManager, pageCleanupTimeoutMs: 50 })
        .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: true });

      const disposal = source.dispose!();
      const disposalState = observeCompletion(disposal);
      await flushMicrotasks();
      expect(page.close).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();

      expect(disposalState()).toBe("fulfilled");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses only visible evidence after an exact official final video route", async () => {
    document.body.innerHTML = `<div data-e2e="video-desc">可见字幕</div><section class="video-info-detail">可见公开正文</section><video></video>`;
    for (const element of document.querySelectorAll("div,section,video")) visible(element);
    const { page, sessionManager } = pageHarness();
    const resolver = new TranscriptSourceResolverImpl({ sessionManager });
    const source = await resolver.resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    expect(page.goto).toHaveBeenCalledWith(qualifyingVideo.canonicalUrl, expect.objectContaining({ waitUntil: "domcontentloaded" }));
    expect(source).toMatchObject({ visibleCaption: "可见字幕", body: "可见公开正文", playback: "normal", localAudioOptIn: false });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("does not promote generic article or content UI into trusted video body evidence", async () => {
    document.body.innerHTML = `
      <article>评论区：这条视频讲得真好。</article>
      <div class="content">相关推荐：另一条热门视频。</div>
      <video></video>
    `;
    for (const element of document.querySelectorAll("article,.content,video")) visible(element);
    const { sessionManager } = pageHarness();
    const source = await new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 5, hydrationPollMs: 1 })
      .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });

    expect(source).toMatchObject({ visibleCaption: null, body: null });
    await expect(source.transcriptService.acquire({
      taskId: crypto.randomUUID(),
      platform: "douyin",
      canonicalUrl: qualifyingVideo.canonicalUrl,
      title: qualifyingVideo.title,
      body: source.body,
      visibleCaption: source.visibleCaption,
      playback: source.playback,
    }, new AbortController().signal)).resolves.toMatchObject({ mode: "metadata-only", text: null });
  });

  it.each([
    ["Douyin", qualifyingVideo, `<section data-testid="note-content">跨平台小红书正文样式。</section>`],
    ["Xiaohongshu", xiaohongshuVideo, `<section class="video-info-detail">跨平台抖音正文样式。</section>`],
  ])("fails closed to metadata-only when %s only exposes the other platform body selector", async (_name, video, markup) => {
    document.body.innerHTML = markup;
    visible(document.querySelector("section")!);
    const { sessionManager } = pageHarness(video.canonicalUrl);
    const source = await new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 5, hydrationPollMs: 1 })
      .resolve(video, new AbortController().signal, { allowLocalAudio: false });

    expect(source).toMatchObject({ visibleCaption: null, body: null, playback: "unavailable" });
    await expect(source.transcriptService.acquire({
      taskId: crypto.randomUUID(), platform: video.platform, canonicalUrl: video.canonicalUrl,
      title: video.title, body: source.body, visibleCaption: source.visibleCaption, playback: source.playback,
    }, new AbortController().signal)).resolves.toMatchObject({ mode: "metadata-only", text: null });
  });

  it.each([
    ["Douyin", qualifyingVideo, `<div data-testid="video-caption">跨平台小红书字幕样式。</div>`],
    ["Xiaohongshu", xiaohongshuVideo, `<div data-e2e="video-desc">跨平台抖音字幕样式。</div>`],
  ])("fails closed to metadata-only when %s only exposes the other platform caption selector", async (_name, video, markup) => {
    document.body.innerHTML = markup;
    visible(document.querySelector("div")!);
    const { sessionManager } = pageHarness(video.canonicalUrl);
    const source = await new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 5, hydrationPollMs: 1 })
      .resolve(video, new AbortController().signal, { allowLocalAudio: false });

    expect(source).toMatchObject({ visibleCaption: null, body: null, playback: "unavailable" });
    await expect(source.transcriptService.acquire({
      taskId: crypto.randomUUID(), platform: video.platform, canonicalUrl: video.canonicalUrl,
      title: video.title, body: source.body, visibleCaption: source.visibleCaption, playback: source.playback,
    }, new AbortController().signal)).resolves.toMatchObject({ mode: "metadata-only", text: null });
  });

  it.each([
    ["no authenticated context", null, qualifyingVideo.canonicalUrl, ""],
    ["navigation failure", "throw", qualifyingVideo.canonicalUrl, ""],
    ["redirect to another host", "page", "https://evil.example/video/video-001", "PUBLIC SECRET"],
    ["wrong platform video identity", "page", "https://www.douyin.com/video/other", "PUBLIC SECRET"],
    ["login page state", "page", qualifyingVideo.canonicalUrl, "请登录后继续浏览"],
    ["verification page state", "page", qualifyingVideo.canonicalUrl, "请完成验证后继续访问"],
    ["unsupported page state", "page", qualifyingVideo.canonicalUrl, "当前页面暂不支持"],
  ])("fails closed without persisted body for %s", async (_name, mode, finalUrl, pageText) => {
    document.body.innerHTML = `<main>${pageText}</main>`; const main = document.querySelector("main")!; visible(main);
    const harness = pageHarness(finalUrl);
    if (mode === "throw") harness.page.goto.mockRejectedValueOnce(new Error("navigation failed"));
    const sessionManager = mode === null ? { getContext: vi.fn(async () => null) } : harness.sessionManager;
    const source = await new TranscriptSourceResolverImpl({ sessionManager }).resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    expect(source).toMatchObject({ visibleCaption: null, body: null, playback: "unavailable", localAudioOptIn: false });
    if (_name === "redirect to another host" || _name === "wrong platform video identity") expect(harness.page.evaluate).not.toHaveBeenCalled();
    if (_name === "login page state" || _name === "verification page state" || _name === "unsupported page state") expect(harness.page.evaluate).toHaveBeenCalledTimes(1);
    const result = await source.transcriptService.acquire({ taskId: crypto.randomUUID(), platform: "douyin", canonicalUrl: qualifyingVideo.canonicalUrl, title: qualifyingVideo.title, body: source.body, visibleCaption: source.visibleCaption, playback: source.playback }, new AbortController().signal);
    expect(result.mode).toBe("metadata-only");
  });

  it("rejects an unsafe selected URL before opening a page", async () => {
    const { page, sessionManager } = pageHarness();
    await expect(new TranscriptSourceResolverImpl({ sessionManager }).resolve({ ...qualifyingVideo, canonicalUrl: "https://evil.example/video/1" }, new AbortController().signal, { allowLocalAudio: false })).rejects.toThrow("unsafe-video-url");
    expect(page.goto).not.toHaveBeenCalled();
  });

  it("waits only a bounded interval for an official SPA detail shell to hydrate into content", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<main aria-busy="true">正在加载</main>`; visible(document.querySelector("main")!);
      const { page, sessionManager } = pageHarness();
      setTimeout(() => {
        document.body.innerHTML = `<section class="video-info-detail">水合完成后的公开视频正文，包含足够的详情内容。</section><video></video>`;
        for (const element of document.querySelectorAll("section,video")) visible(element);
      }, 5);
      const resolution = new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 50, hydrationPollMs: 1 })
        .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
      await vi.advanceTimersByTimeAsync(5);
      const source = await resolution;
      expect(source).toMatchObject({ body: "水合完成后的公开视频正文，包含足够的详情内容。", playback: "normal" });
      expect(page.evaluate.mock.calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed after the bounded hydration deadline for a persistent shell", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<main class="skeleton" aria-busy="true">正在加载</main>`; visible(document.querySelector("main")!);
      const { page, sessionManager } = pageHarness();
      const resolution = new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 5, hydrationPollMs: 1 })
        .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
      await vi.advanceTimersByTimeAsync(5);
      const source = await resolution;
      expect(source).toMatchObject({ visibleCaption: null, body: null, playback: "unavailable" });
      expect(page.evaluate.mock.calls.length).toBeGreaterThan(1);
      expect(page.evaluate.mock.calls.length).toBeLessThan(20);
    } finally {
      vi.useRealTimers();
    }
  });

  it("includes slow page inspection inside the hydration deadline", async () => {
    document.body.innerHTML = `<section class="video-info-detail">超过水合截止时间后才返回的公开视频正文。</section>`; visible(document.querySelector("section")!);
    const { page, sessionManager } = pageHarness();
    page.evaluate.mockImplementation(async (callback: (input: InspectionInput) => unknown, input: InspectionInput) => { await new Promise((resolve) => setTimeout(resolve, 10)); return evaluatedPageResult(callback, input, page.url()); });
    const source = await new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 5, hydrationPollMs: 1 })
      .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    expect(source).toMatchObject({ visibleCaption: null, body: null, playback: "unavailable" });
  });

  it("aborts and closes the detail page while bounded hydration is pending", async () => {
    document.body.innerHTML = `<main class="skeleton" aria-busy="true">正在加载</main>`; visible(document.querySelector("main")!);
    const { page, sessionManager } = pageHarness(); const controller = new AbortController();
    setTimeout(() => controller.abort(), 5);
    await expect(new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 100, hydrationPollMs: 10 })
      .resolve(qualifyingVideo, controller.signal, { allowLocalAudio: false })).rejects.toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("does not trust evidence when the SPA changes route between safety and evidence snapshots", async () => {
    document.body.innerHTML = `<article>错误路由上的可见正文不应成为可信证据。</article><video></video>`;
    for (const element of document.querySelectorAll("article,video")) visible(element);
    const { page, sessionManager } = pageHarness(); let currentUrl = qualifyingVideo.canonicalUrl; let evaluations = 0;
    page.url.mockImplementation(() => currentUrl);
    page.evaluate.mockImplementation(async (callback: (input: InspectionInput) => unknown, input: InspectionInput) => {
      evaluations += 1; const result = callback(input);
      if (evaluations === 1) currentUrl = "https://www.douyin.com/video/other";
      return typeof result === "object" && result !== null && "evidence" in result
        ? { ...result, url: currentUrl, title: "公开视频" }
        : result;
    });
    const source = await new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 50, hydrationPollMs: 1 })
      .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    expect(source).toMatchObject({ visibleCaption: null, body: null, playback: "unavailable" });
  });

  it("bounds a permanently pending detail inspection and closes the page", async () => {
    const { page, sessionManager } = pageHarness(); page.evaluate.mockImplementation(() => new Promise(() => undefined));
    const source = new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 5, hydrationPollMs: 1 })
      .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    await expect(Promise.race([source, new Promise((resolve) => setTimeout(() => resolve("not-bounded"), 50))])).resolves.not.toBe("not-bounded");
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("aborts a permanently pending detail inspection and closes the page", async () => {
    const { page, sessionManager } = pageHarness(); page.evaluate.mockImplementation(() => new Promise(() => undefined));
    const controller = new AbortController(); setTimeout(() => controller.abort(), 5);
    const source = new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 100, hydrationPollMs: 1 })
      .resolve(qualifyingVideo, controller.signal, { allowLocalAudio: false });
    await expect(Promise.race([source, new Promise((_resolve, reject) => setTimeout(() => reject(new Error("not-aborted")), 50))])).rejects.toMatchObject({ name: "AbortError" });
    expect(page.close).toHaveBeenCalledOnce();
  });
});
