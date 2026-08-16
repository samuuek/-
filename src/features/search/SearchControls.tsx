import { useEffect } from "react";
import type { SearchFilters } from "../../domain/video";
import type { PlatformAccountStatuses } from "../../types/radar-api";

interface SearchControlsProps {
  searchText: string;
  onSearchTextChange(value: string): void;
  filters: SearchFilters;
  onFiltersChange(patch: Partial<SearchFilters>): void;
  running: boolean;
  onStart(): void;
  onCancel(): void;
  platformStatuses?: PlatformAccountStatuses;
  platformStatusesLoaded?: boolean;
}

function nullableNumber(value: string): number | null {
  return value === "" ? null : Number(value);
}

export function SearchControls({
  searchText,
  onSearchTextChange,
  filters,
  onFiltersChange,
  running,
  onStart,
  onCancel,
  platformStatuses = { douyin: "authenticated", xiaohongshu: "authenticated" },
  platformStatusesLoaded = true,
}: SearchControlsProps) {
  const availablePlatforms = filters.platforms.filter((platform) => platformStatuses[platform] === "authenticated");
  useEffect(() => {
    if (platformStatusesLoaded && availablePlatforms.length !== filters.platforms.length) {
      onFiltersChange({ platforms: availablePlatforms });
    }
  }, [availablePlatforms, filters.platforms.length, onFiltersChange, platformStatusesLoaded]);

  const togglePlatform = (platform: "douyin" | "xiaohongshu") => {
    const platforms = filters.platforms.includes(platform)
      ? filters.platforms.filter((item) => item !== platform)
      : [...filters.platforms, platform];
    onFiltersChange({ platforms });
  };

  return (
    <section className="search-panel" aria-label="搜索条件">
      <div className="search-row">
        <label className="search-field search-field--wide">
          <span>主题或 #话题</span>
          <input
            type="search"
            value={searchText}
            onChange={(event) => onSearchTextChange(event.target.value)}
            placeholder="例如：职场成长 #工作汇报"
          />
        </label>
        <button
          className="primary-button"
          type="button"
          onClick={onStart}
          disabled={running || searchText.trim().length === 0 || availablePlatforms.length === 0}
        >
          {running ? "搜索中…" : "开始搜索"}
        </button>
        <button className="secondary-button" type="button" onClick={onCancel} disabled={!running}>
          取消搜索
        </button>
      </div>

      <fieldset className="platform-fieldset">
        <legend>搜索平台</legend>
        <label><input type="checkbox" checked={platformStatuses.douyin === "authenticated" && filters.platforms.includes("douyin")} disabled={platformStatuses.douyin !== "authenticated"} onChange={() => togglePlatform("douyin")} /> 抖音</label>
        <label><input type="checkbox" checked={platformStatuses.xiaohongshu === "authenticated" && filters.platforms.includes("xiaohongshu")} disabled={platformStatuses.xiaohongshu !== "authenticated"} onChange={() => togglePlatform("xiaohongshu")} /> 小红书</label>
      </fieldset>

      <div className="filter-grid">
        <label><span>最大粉丝数</span><input type="number" min="0" value={filters.maxFollowers ?? ""} onChange={(event) => onFiltersChange({ maxFollowers: nullableNumber(event.target.value) })} /></label>
        <label><span>最小点赞数</span><input type="number" min="0" value={filters.minLikes ?? ""} onChange={(event) => onFiltersChange({ minLikes: nullableNumber(event.target.value) })} /></label>
        <label htmlFor="minimum-ratio"><span>最小赞粉比</span><div className="suffix-input"><input id="minimum-ratio" aria-label="最小赞粉比" type="number" min="0" step="1" value={filters.minLikeFollowerRatio === null ? "" : filters.minLikeFollowerRatio * 100} onChange={(event) => onFiltersChange({ minLikeFollowerRatio: event.target.value === "" ? null : Number(event.target.value) / 100 })} /><span>%</span></div></label>
        <label><span>发布时间</span><select aria-label="发布时间" value={filters.publishedWithinDays ?? ""} onChange={(event) => onFiltersChange({ publishedWithinDays: nullableNumber(event.target.value) })}><option value="1">近 24 小时</option><option value="7">近 7 天</option><option value="30">近 30 天</option><option value="90">近 90 天</option><option value="">不限</option></select></label>
        <label><span>单平台上限</span><input type="number" min="1" max="200" value={filters.perPlatformLimit} onChange={(event) => onFiltersChange({ perPlatformLimit: Number(event.target.value) })} /></label>
      </div>
    </section>
  );
}
