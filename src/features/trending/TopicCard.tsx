import type { TrendingTopic } from "../../domain/trending";

function formatMetric(value: number | null): string {
  if (value === null) return "暂无数据";
  if (value >= 10_000) return `${Number((value / 10_000).toFixed(1))}万`;
  return new Intl.NumberFormat("zh-CN").format(value);
}

function platformLabel(topic: TrendingTopic): string {
  if (topic.platforms.length === 2) return "抖音 + 小红书";
  return topic.platforms[0] === "douyin" ? "抖音" : "小红书";
}

export function TopicCard({ topic, onSearch }: { topic: TrendingTopic; onSearch(topic: string): void }) {
  const trend = topic.trend === null ? "暂无趋势" : topic.trend >= 0 ? `↑ ${(topic.trend * 100).toFixed(0)}%` : `↓ ${Math.abs(topic.trend * 100).toFixed(0)}%`;
  return (
    <article className="topic-card" aria-label={`热门话题第 ${topic.rank} 名：${topic.name}`}>
      <div className="trending-card__rank">#{topic.rank}</div>
      <div className="trending-card__heading">
        <p>{platformLabel(topic)}</p>
        <h4>#{topic.name}</h4>
      </div>
      <dl className="trending-metrics">
        <div><dt>相关视频</dt><dd>{topic.relatedVideoCount}</dd></div>
        <div><dt>总互动</dt><dd>{formatMetric(topic.totalVisibleInteractions)}</dd></div>
        <div><dt>趋势</dt><dd>{trend}</dd></div>
        <div><dt>数据</dt><dd>完整度 {Math.round(topic.completeness.ratio * 100)}%</dd></div>
      </dl>
      <button className="secondary-button" type="button" onClick={() => onSearch(`#${topic.name}`)}>搜索该话题</button>
    </article>
  );
}
