import type { TrendingLimit, TrendingScope, TrendingWindow } from "../../domain/trending";

interface TrendingControlsProps {
  scope: TrendingScope;
  window: TrendingWindow;
  limit: TrendingLimit;
  startDate: string;
  endDate: string;
  running: boolean;
  disabled: boolean;
  error: string | null;
  onScopeChange(value: TrendingScope): void;
  onWindowChange(value: TrendingWindow): void;
  onLimitChange(value: TrendingLimit): void;
  onStartDateChange(value: string): void;
  onEndDateChange(value: string): void;
  onDiscover(): void;
  onCancel(): void;
}

export function TrendingControls(props: TrendingControlsProps) {
  return (
    <section className="trending-controls" aria-label="热门筛选">
      <div className="trending-controls__grid">
        <label><span>热门范围</span><select aria-label="热门范围" value={props.scope} disabled={props.running || props.disabled} onChange={(event) => props.onScopeChange(event.target.value as TrendingScope)}><option value="all">全平台</option><option value="douyin">抖音</option><option value="xiaohongshu">小红书</option><option value="current-topic">当前搜索主题</option></select></label>
        <label><span>时间范围</span><select aria-label="时间范围" value={props.window} disabled={props.running || props.disabled} onChange={(event) => props.onWindowChange(event.target.value as TrendingWindow)}><option value="24h">近 24 小时</option><option value="7d">近 7 天</option><option value="30d">近 30 天</option><option value="custom">自定义日期</option></select></label>
        <label><span>显示数量</span><select aria-label="显示数量" value={props.limit} disabled={props.running || props.disabled} onChange={(event) => props.onLimitChange(Number(event.target.value) as TrendingLimit)}><option value="5">Top 5</option><option value="10">Top 10</option><option value="20">Top 20</option></select></label>
        {props.window === "custom" && <>
          <label><span>开始日期</span><input aria-label="开始日期" type="date" value={props.startDate} disabled={props.running || props.disabled} onChange={(event) => props.onStartDateChange(event.target.value)} /></label>
          <label><span>结束日期</span><input aria-label="结束日期" type="date" value={props.endDate} disabled={props.running || props.disabled} onChange={(event) => props.onEndDateChange(event.target.value)} /></label>
        </>}
      </div>
      <div className="trending-controls__actions">
        {props.running
          ? <button className="secondary-button" type="button" onClick={props.onCancel}>取消刷新</button>
          : <button className="primary-button" type="button" disabled={props.disabled} onClick={props.onDiscover}>刷新热门</button>}
      </div>
      {props.error !== null && <p className="trending-error" role="alert">{props.error}</p>}
    </section>
  );
}
