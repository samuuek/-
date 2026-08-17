import { afterEach, describe, expect, it, vi } from "vitest";
import { collectVisiblePageEvidence, TranscriptSourceResolverImpl } from "./transcript-source-resolver";
import { qualifyingVideo } from "../../tests/fixtures/videos";

function visible(element: Element, width = 640, height = 360) {
  Object.defineProperty(element, "checkVisibility", { configurable: true, value: () => true });
  Object.defineProperty(element, "getBoundingClientRect", { configurable: true, value: () => ({ width, height }) });
}

function evaluatedPageResult<T>(callback: () => T, url: string): T {
  const result = callback();
  return typeof result === "object" && result !== null && "evidence" in result
    ? { ...result, url, title: "公开视频" } as T
    : result;
}

function pageHarness(finalUrl = qualifyingVideo.canonicalUrl) {
  const page = {
    goto: vi.fn(async () => undefined), url: vi.fn(() => finalUrl), title: vi.fn(async () => "公开视频"),
    evaluate: vi.fn(async (callback: () => unknown) => evaluatedPageResult(callback, page.url())), close: vi.fn(async () => undefined),
  };
  const context = { close: async () => undefined, openLoginPage: async () => undefined, newPage: async () => page as never };
  return { page, sessionManager: { getContext: vi.fn(async () => context) } };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("collectVisiblePageEvidence", () => {
  it("ignores hidden/zero-area text and accepts only visible caption, body, and video", () => {
    document.body.innerHTML = `<main style="display:none"><p data-testid="video-caption">HIDDEN SECRET</p></main><article>VISIBLE BODY</article><video></video>`;
    const article = document.querySelector("article")!; const video = document.querySelector("video")!;
    visible(article); visible(video);
    expect(collectVisiblePageEvidence(document)).toEqual({ caption: null, body: "VISIBLE BODY", hasVisibleVideo: true });
    Object.defineProperty(article, "getBoundingClientRect", { configurable: true, value: () => ({ width: 0, height: 0 }) });
    expect(collectVisiblePageEvidence(document).body).toBeNull();
  });

  it("collects Xiaohongshu's visible detail body selector", () => {
    document.body.innerHTML = `<section class="note-content">小红书公开视频详情正文，包含完整可见内容。</section>`;
    visible(document.querySelector("section")!);
    expect(collectVisiblePageEvidence(document).body).toBe("小红书公开视频详情正文，包含完整可见内容。");
  });
});

describe("TranscriptSourceResolverImpl", () => {
  it("uses only visible evidence after an exact official final video route", async () => {
    document.body.innerHTML = `<div data-e2e="video-desc">可见字幕</div><article>可见公开正文</article><video></video>`;
    for (const element of document.querySelectorAll("div,article,video")) visible(element);
    const { page, sessionManager } = pageHarness();
    const resolver = new TranscriptSourceResolverImpl({ sessionManager });
    const source = await resolver.resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    expect(page.goto).toHaveBeenCalledWith(qualifyingVideo.canonicalUrl, expect.objectContaining({ waitUntil: "domcontentloaded" }));
    expect(source).toMatchObject({ visibleCaption: "可见字幕", body: "可见公开正文", playback: "normal", localAudioOptIn: false });
    expect(page.close).toHaveBeenCalledOnce();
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
    document.body.innerHTML = `<main aria-busy="true">正在加载</main>`; visible(document.querySelector("main")!);
    const { page, sessionManager } = pageHarness();
    setTimeout(() => {
      document.body.innerHTML = `<article>水合完成后的公开视频正文，包含足够的详情内容。</article><video></video>`;
      for (const element of document.querySelectorAll("article,video")) visible(element);
    }, 5);
    const source = await new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 50, hydrationPollMs: 1 })
      .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    expect(source).toMatchObject({ body: "水合完成后的公开视频正文，包含足够的详情内容。", playback: "normal" });
    expect(page.evaluate.mock.calls.length).toBeGreaterThan(1);
  });

  it("fails closed after the bounded hydration deadline for a persistent shell", async () => {
    document.body.innerHTML = `<main class="skeleton" aria-busy="true">正在加载</main>`; visible(document.querySelector("main")!);
    const { page, sessionManager } = pageHarness();
    const source = await new TranscriptSourceResolverImpl({ sessionManager, hydrationTimeoutMs: 5, hydrationPollMs: 1 })
      .resolve(qualifyingVideo, new AbortController().signal, { allowLocalAudio: false });
    expect(source).toMatchObject({ visibleCaption: null, body: null, playback: "unavailable" });
    expect(page.evaluate.mock.calls.length).toBeGreaterThan(1);
    expect(page.evaluate.mock.calls.length).toBeLessThan(20);
  });

  it("includes slow page inspection inside the hydration deadline", async () => {
    document.body.innerHTML = `<article>超过水合截止时间后才返回的公开视频正文。</article>`; visible(document.querySelector("article")!);
    const { page, sessionManager } = pageHarness();
    page.evaluate.mockImplementation(async (callback: () => unknown) => { await new Promise((resolve) => setTimeout(resolve, 10)); return evaluatedPageResult(callback, page.url()); });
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
    page.evaluate.mockImplementation(async (callback: () => unknown) => {
      evaluations += 1; const result = callback();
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
