import { useEffect, useState } from "react";
import type { Platform } from "../../domain/video";
import type { AccountStatus, PlatformAccountStatuses } from "../../types/radar-api";

const platforms: readonly Platform[] = ["douyin", "xiaohongshu"];
const platformNames: Record<Platform, string> = {
  douyin: "抖音",
  xiaohongshu: "小红书",
};
const statusNames: Record<AccountStatus, string> = {
  "logged-out": "未登录",
  authenticated: "已登录",
  expired: "登录已失效",
  "verification-required": "等待验证",
};

const initialStatuses: PlatformAccountStatuses = {
  douyin: "logged-out",
  xiaohongshu: "logged-out",
};

export function usePlatformAccountStatuses(): { statuses: PlatformAccountStatuses; loaded: boolean; available: boolean } {
  const [statuses, setStatuses] = useState<PlatformAccountStatuses>(initialStatuses);
  const [loaded, setLoaded] = useState(false);
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let active = true;
    let requestSequence = 0;
    const accounts = window.radar.accounts;
    if (accounts === undefined) {
      setLoaded(true);
      return () => { active = false; };
    }
    setAvailable(true);
    const refresh = () => {
      const request = ++requestSequence;
      void Promise.all(platforms.map(async (platform) => [platform, await accounts.getStatus(platform)] as const))
        .then((entries) => {
          if (active && request === requestSequence) {
            setStatuses(Object.fromEntries(entries) as PlatformAccountStatuses);
            setLoaded(true);
            setAvailable(true);
          }
        })
        .catch(() => {
          if (active && request === requestSequence) {
            setStatuses(initialStatuses);
            setLoaded(true);
            setAvailable(false);
          }
        });
    };
    refresh();
    const poll = window.setInterval(refresh, 2_000);
    return () => {
      active = false;
      window.clearInterval(poll);
    };
  }, []);

  return { statuses, loaded, available };
}

export function PlatformAccounts() {
  const accountState = usePlatformAccountStatuses();
  const [statuses, setStatuses] = useState<PlatformAccountStatuses>(accountState.statuses);

  useEffect(() => setStatuses(accountState.statuses), [accountState.statuses]);

  const openLogin = async (platform: Platform) => {
    const accounts = window.radar.accounts;
    if (accounts === undefined) return;
    const status = await accounts.openLogin(platform);
    setStatuses((current) => ({ ...current, [platform]: status }));
  };

  const clearSession = async (platform: Platform) => {
    const accounts = window.radar.accounts;
    if (accounts === undefined) return;
    await accounts.clearSession(platform);
    setStatuses((current) => ({ ...current, [platform]: "logged-out" }));
  };

  return (
    <section className="platform-accounts" aria-labelledby="platform-accounts-heading">
      <header className="settings-header">
        <h2 id="platform-accounts-heading">平台账号</h2>
        <p>登录状态与浏览器资料分别保存在此电脑，每个平台互不影响。</p>
        {accountState.loaded && !accountState.available && <p role="status">账号服务不可用</p>}
      </header>
      <div className="account-grid">
        {platforms.map((platform) => {
          const name = platformNames[platform];
          const status = statuses[platform];
          return (
            <article className="account-card" key={platform}>
              <div>
                <h3>{name}</h3>
                <p className={`account-status account-status--${status}`}>{name} {statusNames[status]}</p>
              </div>
              <div className="account-actions">
                <button
                  className="primary-button"
                  type="button"
                  disabled={!accountState.loaded || !accountState.available}
                  aria-label={`${name} ${status === "logged-out" ? "扫码登录" : "重新登录"}`}
                  onClick={() => void openLogin(platform)}
                >
                  {status === "logged-out" ? "扫码登录" : "重新登录"}
                </button>
                {status !== "logged-out" && (
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={!accountState.loaded || !accountState.available}
                    aria-label={`${name} 退出登录`}
                    onClick={() => void clearSession(platform)}
                  >
                    退出登录
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
