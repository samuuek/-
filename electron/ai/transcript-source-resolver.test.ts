import { afterEach, describe, expect, it, vi } from "vitest";
import { collectVisiblePageEvidence, TranscriptSourceResolverImpl } from "./transcript-source-resolver";
import { qualifyingVideo } from "../../tests/fixtures/videos";

function visible(element: Element, width = 640, height = 360) {
  Object.defineProperty(element, "checkVisibility", { configurable: true, value: () => true });
  Object.defineProperty(element, "getBoundingClientRect", { configurable: true, value: () => ({ width, height }) });
}

function pageHarness(finalUrl = qualifyingVideo.canonicalUrl) {
  const page = {
    goto: vi.fn(async () => undefined), url: vi.fn(() => finalUrl), title: vi.fn(async () => "公开视频"),
    evaluate: vi.fn(async (callback: () => unknown) => callback()), close: vi.fn(async () => undefined),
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
});
