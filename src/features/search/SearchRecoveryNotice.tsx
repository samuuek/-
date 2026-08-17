import type { SearchRecoveryNoticeState } from "../../types/radar-api";

interface SearchRecoveryNoticeProps {
  recovery: SearchRecoveryNoticeState;
  running: boolean;
  onResume(): void;
}

const platformNames = {
  douyin: "抖音",
  xiaohongshu: "小红书",
} as const;

export function SearchRecoveryNotice({ recovery, running, onResume }: SearchRecoveryNoticeProps) {
  const platformName = platformNames[recovery.platform];
  const heading = recovery.reason === "login-expired"
    ? `${platformName}登录已失效`
    : recovery.reason === "verification-required"
      ? `${platformName}搜索需要手动验证`
      : `${platformName}搜索暂不可用`;

  return (
    <section className="recovery-notice" aria-labelledby="search-recovery-heading">
      <div className="recovery-notice__body">
        <p className="recovery-notice__eyebrow">搜索进度已安全保存</p>
        <h3 id="search-recovery-heading">{heading}</h3>
        <p>已保留 {recovery.preservedCount} 条符合条件的结果</p>
        <p className="recovery-notice__diagnostic">安全诊断：{recovery.diagnostic}</p>
        {recovery.pageUrl !== null && (
          <a href={recovery.pageUrl} target="_blank" rel="noreferrer">查看平台页面</a>
        )}
      </div>
      {recovery.resumable && (
        <button className="primary-button" type="button" disabled={running} onClick={onResume}>
          {running ? "继续中…" : "继续"}
        </button>
      )}
    </section>
  );
}
