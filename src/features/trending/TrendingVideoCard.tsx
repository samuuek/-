import type { TrendingVideo } from "../../domain/trending";

function metric(value: number | null): string {
  if (value === null) return "暂无数据";
  if (value >= 10_000) return `${Number((value / 10_000).toFixed(1))}万`;
  return new Intl.NumberFormat("zh-CN").format(value);
}

export function TrendingVideoCard({ video, onAnalyze }: { video: TrendingVideo; onAnalyze(video: TrendingVideo): void }) {
  const platform = video.platform === "douyin" ? "抖音" : "小红书";
  const ratio = video.likeFollowerRatio === null ? "暂无数据" : `${Number((video.likeFollowerRatio * 100).toFixed(1))}%`;
  const published = video.publishedAt === null ? "暂无数据" : new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric" }).format(new Date(video.publishedAt));
  return (
    <article className="trending-video-card" aria-label={`热门视频第 ${video.rank} 名：${video.title}`}>
      <div className="trending-card__rank">#{video.rank}</div>
      <div className="trending-card__heading">
        <p>{platform} · {video.authorName}</p>
        <h4>{video.title}</h4>
        <span>热度 {(video.heatScore * 100).toFixed(1)}</span>
      </div>
      <p className="trending-video-card__meta">发布于 {published} · 来源：{platform}公开热门页面</p>
      <dl className="trending-metrics">
        <div><dt>粉丝</dt><dd>{metric(video.followers)}</dd></div>
        <div><dt>点赞</dt><dd>{metric(video.likes)}</dd></div>
        <div><dt>评论</dt><dd>{metric(video.comments)}</dd></div>
        <div><dt>赞粉比</dt><dd>{ratio}</dd></div>
      </dl>
      <p className="trending-completeness">完整度 {Math.round(video.completeness.ratio * 100)}%</p>
      <div className="result-card__actions trending-card__actions">
        <a href={video.canonicalUrl} target="_blank" rel="noreferrer">打开原视频</a>
        <button type="button" onClick={() => onAnalyze(video)}>拆解视频</button>
      </div>
    </article>
  );
}
