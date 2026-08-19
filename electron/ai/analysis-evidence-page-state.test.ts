import { describe, expect, it } from "vitest";
import { detectAnalysisEvidencePageState } from "./analysis-evidence-page-state";
import { qualifyingVideo } from "../../tests/fixtures/videos";

const xiaohongshuVideo = {
  ...qualifyingVideo,
  platform: "xiaohongshu" as const,
  platformVideoId: "note-001",
  canonicalUrl: "https://www.xiaohongshu.com/explore/note-001",
};
const emptyEvidence = { caption: null, body: null, hasVisibleVideo: false };

describe("detectAnalysisEvidencePageState", () => {
  it.each([
    ["Douyin caption detail", qualifyingVideo, qualifyingVideo.canonicalUrl, { caption: "公开视频字幕", body: null, hasVisibleVideo: true }],
    ["Xiaohongshu body detail", xiaohongshuVideo, xiaohongshuVideo.canonicalUrl, { caption: null, body: "这是小红书公开视频正文，包含足够的详情内容。", hasVisibleVideo: false }],
    ["visible video without text", qualifyingVideo, qualifyingVideo.canonicalUrl, { caption: null, body: null, hasVisibleVideo: true }],
  ])("accepts %s only as exact detail content", (_name, video, url, evidence) => {
    expect(detectAnalysisEvidencePageState({ video, url, title: "公开视频详情", text: "作者 点赞 评论", evidence, hasSkeleton: false })).toBe("content");
  });

  it.each([
    ["empty Douyin work", "作品不存在或已删除", "empty"],
    ["empty Xiaohongshu note", "笔记不存在，内容已失效", "empty"],
    ["generic unsupported detail", "当前页面暂不支持", "unsupported"],
    ["empty SPA shell", "抖音 发现 关注 登录", "shell"],
  ] as const)("fails closed for %s", (_name, text, expected) => {
    expect(detectAnalysisEvidencePageState({ video: qualifyingVideo, url: qualifyingVideo.canonicalUrl, title: "", text, evidence: emptyEvidence, hasSkeleton: false })).toBe(expected);
  });

  it("keeps verification and login ahead of apparently valid evidence", () => {
    const evidence = { caption: "不可信字幕", body: "不可信详情正文", hasVisibleVideo: true };
    expect(detectAnalysisEvidencePageState({ video: qualifyingVideo, url: qualifyingVideo.canonicalUrl, title: "", text: "请完成验证后继续访问", evidence, hasSkeleton: false })).toBe("verification");
    expect(detectAnalysisEvidencePageState({ video: qualifyingVideo, url: qualifyingVideo.canonicalUrl, title: "", text: "请登录后继续浏览", evidence, hasSkeleton: false })).toBe("logged-out");
  });

  it("keeps skeletons and wrong detail routes out of content", () => {
    const evidence = { caption: "尚未水合字幕", body: null, hasVisibleVideo: true };
    expect(detectAnalysisEvidencePageState({ video: qualifyingVideo, url: qualifyingVideo.canonicalUrl, title: "", text: "", evidence, hasSkeleton: true })).toBe("shell");
    expect(detectAnalysisEvidencePageState({ video: qualifyingVideo, url: "https://www.douyin.com/video/other", title: "公开视频", text: "作者 点赞", evidence, hasSkeleton: false })).toBe("unsupported");
    expect(detectAnalysisEvidencePageState({ video: xiaohongshuVideo, url: "https://www.xiaohongshu.com/explore/other", title: "公开笔记", text: "作者 点赞", evidence, hasSkeleton: false })).toBe("unsupported");
  });

  it("requires an ID-less canonical URL to remain an exact platform detail route", () => {
    const evidence = { caption: "公开视频字幕", body: null, hasVisibleVideo: true };
    const detailFallback = { ...qualifyingVideo, platformVideoId: null, canonicalUrl: "https://www.douyin.com/video/url-fallback-id" };
    expect(detectAnalysisEvidencePageState({ video: detailFallback, url: detailFallback.canonicalUrl, title: "", text: "", evidence, hasSkeleton: false })).toBe("content");
    const searchFallback = { ...qualifyingVideo, platformVideoId: null, canonicalUrl: "https://www.douyin.com/search/topic" };
    expect(detectAnalysisEvidencePageState({ video: searchFallback, url: searchFallback.canonicalUrl, title: "", text: "", evidence, hasSkeleton: false })).toBe("unsupported");
    const discoveryFallback = { ...xiaohongshuVideo, platformVideoId: null, canonicalUrl: "https://www.xiaohongshu.com/discovery/item" };
    expect(detectAnalysisEvidencePageState({ video: discoveryFallback, url: discoveryFallback.canonicalUrl, title: "", text: "", evidence, hasSkeleton: false })).toBe("unsupported");
  });

  it("rejects platform IDs containing raw or encoded path separators", () => {
    const evidence = { caption: "不可信字幕", body: null, hasVisibleVideo: true };
    const rawSlash = { ...qualifyingVideo, platformVideoId: "a/b", canonicalUrl: "https://www.douyin.com/video/a/b" };
    expect(detectAnalysisEvidencePageState({ video: rawSlash, url: rawSlash.canonicalUrl, title: "", text: "", evidence, hasSkeleton: false })).toBe("unsupported");
    const encodedSlash = { ...xiaohongshuVideo, platformVideoId: "a/b", canonicalUrl: "https://www.xiaohongshu.com/explore/a%2Fb" };
    expect(detectAnalysisEvidencePageState({ video: encodedSlash, url: encodedSlash.canonicalUrl, title: "", text: "", evidence, hasSkeleton: false })).toBe("unsupported");
  });
});
