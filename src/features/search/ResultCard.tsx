import { calculateLikeFollowerRatio } from "../../domain/filters";
import { videoStableKey, type SearchResultRecord } from "../../domain/video";

interface ResultCardProps {
  video: SearchResultRecord;
  selected: boolean;
  onSelectedChange(): void;
  onAnalyze(video: SearchResultRecord): void;
}

function formatMetric(value: number | null): string {
  if (value === null) return "暂无数据";
  if (value >= 10_000) return `${Number((value / 10_000).toFixed(1))}万`;
  return new Intl.NumberFormat("zh-CN").format(value);
}

function formatRatio(video: SearchResultRecord): string {
  const value = calculateLikeFollowerRatio(video.likes, video.followers);
  return value === null ? "暂无数据" : `${Number((value * 100).toFixed(1))}%`;
}

function formatDate(value: string | null): string {
  if (value === null) return "暂无数据";
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric" }).format(new Date(value));
}

export function ResultCard({ video, selected, onSelectedChange, onAnalyze }: ResultCardProps) {
  const platformName = video.platform === "douyin" ? "抖音" : "小红书";
  const selectionLabel = `选择视频：${video.title}`;

  return (
    <article className={selected ? "result-card result-card--selected" : "result-card"}>
      <div className="result-card__heading">
        <label className="selection-control">
          <input type="checkbox" checked={selected} onChange={onSelectedChange} />
          <span className="sr-only">{selectionLabel}</span>
        </label>
        <div>
          <p className="result-card__byline">{platformName} · {video.authorName}</p>
          <h3>{video.title}</h3>
        </div>
        <span className="content-type">{video.contentType ?? "暂无数据"}</span>
      </div>

      <p className="result-card__date">发布于 {formatDate(video.publishedAt)}</p>
      <div className="tag-list" aria-label="匹配信息">
        <span className="match-type">{{
          "direct-topic": "直接主题命中",
          hashtag: "话题标签命中",
          related: "相关结果",
        }[video.matchType]}</span>
        {video.matchedTerms.length === 0
          ? <span>无直接命中词</span>
          : video.matchedTerms.map((term) => <span key={term}>{term}</span>)}
      </div>
      <dl className="metric-list">
        <div><dt>粉丝</dt><dd>{formatMetric(video.followers)}</dd></div>
        <div><dt>点赞</dt><dd>{formatMetric(video.likes)}</dd></div>
        <div><dt>评论</dt><dd>{formatMetric(video.comments)}</dd></div>
        <div><dt>赞粉比</dt><dd>{formatRatio(video)}</dd></div>
      </dl>
      <div className="result-card__actions">
        <a href={video.canonicalUrl} target="_blank" rel="noreferrer">打开原视频</a>
        <a href={video.authorUrl} target="_blank" rel="noreferrer">作者主页</a>
        <button type="button" onClick={() => onAnalyze(video)}>拆解视频</button>
      </div>
      <span className="sr-only">{videoStableKey(video)}</span>
    </article>
  );
}
