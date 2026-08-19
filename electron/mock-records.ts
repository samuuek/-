import type { Platform, VideoRecord } from "../src/domain/video";

const ONE_DAY_MS = 24 * 60 * 60 * 1_000;

export function createMockRecords(platform: Platform, count: number, referenceTime: number): VideoRecord[] {
  const platformName = platform === "douyin" ? "抖音" : "小红书";
  return Array.from({ length: count }, (_, index) => ({
    platform,
    platformVideoId: `${platform}-work-${String(index + 1).padStart(3, "0")}`,
    canonicalUrl: platform === "douyin"
      ? `https://www.douyin.com/video/${platform}-work-${index + 1}`
      : `https://www.xiaohongshu.com/explore/${platform}-work-${index + 1}`,
    authorPlatformId: `${platform}-author-${index + 1}`,
    authorName: `${platformName}职场研究员${index + 1}`,
    authorUrl: platform === "douyin"
      ? `https://www.douyin.com/user/${platform}-author-${index + 1}`
      : `https://www.xiaohongshu.com/user/profile/${platform}-author-${index + 1}`,
    title: index === 0 ? "拒绝无效加班的三句话" : `工作汇报的高赞表达 ${index + 1}`,
    body: "职场成长与工作汇报的公开内容示例",
    contentType: index % 2 === 0 ? "口播" : "图文",
    hashtags: ["职场成长", "工作汇报", `热门话题${index + 1}`],
    publishedAt: new Date(referenceTime - index * ONE_DAY_MS).toISOString(),
    followers: 30_000 + index * 500,
    likes: 18_000 + index * 120,
    comments: 860 + index * 9,
    collections: 1_200 + index * 10,
    shares: 540 + index * 4,
    capturedAt: new Date(referenceTime + index).toISOString(),
  }));
}
