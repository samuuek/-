import { videoStableKey, type SearchResultRecord } from "../../domain/video";
import { ResultCard } from "./ResultCard";

interface ResultListProps {
  videos: readonly SearchResultRecord[];
  selected: ReadonlySet<string>;
  onToggleSelected(video: SearchResultRecord): void;
  onAnalyze(video: SearchResultRecord): void;
}

export function ResultList({ videos, selected, onToggleSelected, onAnalyze }: ResultListProps) {
  if (videos.length === 0) {
    return <div className="empty-state">输入主题开始寻找低粉高赞视频。</div>;
  }

  return (
    <section className="result-list" aria-label="搜索结果">
      {videos.map((video) => {
        const key = videoStableKey(video);
        return (
          <ResultCard
            key={key}
            video={video}
            selected={selected.has(key)}
            onSelectedChange={() => onToggleSelected(video)}
            onAnalyze={onAnalyze}
          />
        );
      })}
    </section>
  );
}
