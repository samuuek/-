import { useEffect, useRef, useState } from "react";
import type { CloudAccountSnapshot } from "../../types/radar-api";

const unavailableSnapshot: CloudAccountSnapshot = {
  status: "unavailable",
  profile: null,
  persistence: "memory-only",
  error: null,
};

type PendingAction = "login" | "cancel" | "refresh" | "logout";

function profileInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/u).filter(Boolean);
  if (parts.length > 1) return parts.slice(0, 2).map((part) => Array.from(part)[0]).join("");
  return Array.from(parts[0] ?? "灵").slice(0, 2).join("");
}

function unavailableStatusText(error: string | null): string {
  if (error === "Cloud service is unavailable") return "云端账号接口暂时不可用";
  if (error === "Cloud token service is unavailable") return "登录令牌服务暂时不可用";
  if (error === "Cloud profile service is unavailable") return "账号资料服务暂时不可用";
  if (error === "Cloud sign-in could not be completed") return "登录流程未能完成";
  return "软件账号服务暂时不可用";
}

export function SoftwareAccount() {
  const bridgeAvailable = window.radar.cloudAccount !== undefined;
  const [account, setAccount] = useState<CloudAccountSnapshot>(unavailableSnapshot);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const sequence = useRef(0);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    const cloudAccount = window.radar.cloudAccount;
    if (cloudAccount === undefined) {
      setAccount(unavailableSnapshot);
      return () => {
        active = false;
        mounted.current = false;
      };
    }

    const removeProgressListener = cloudAccount.onProgress((next) => {
      if (!active) return;
      sequence.current += 1;
      setAccount(next);
    });
    const initialSequence = sequence.current;
    void cloudAccount.snapshot()
      .then((initial) => {
        if (active && sequence.current === initialSequence) setAccount(initial);
      })
      .catch(() => {
        if (active && sequence.current === initialSequence) setAccount(unavailableSnapshot);
      });

    return () => {
      active = false;
      mounted.current = false;
      removeProgressListener();
    };
  }, []);

  const applyFailure = (request: number) => {
    if (!mounted.current || sequence.current !== request) return;
    setAccount((current) => ({ ...unavailableSnapshot, profile: current.profile }));
  };

  const finishAction = (action: PendingAction) => {
    if (!mounted.current) return;
    setPendingAction((current) => current === action ? null : current);
  };

  const runSnapshotAction = async (
    action: Exclude<PendingAction, "login">,
    operation: () => Promise<CloudAccountSnapshot>,
  ) => {
    if (pendingAction !== null) return;
    const request = ++sequence.current;
    setPendingAction(action);
    try {
      const next = await operation();
      if (mounted.current && sequence.current === request) setAccount(next);
    } catch {
      applyFailure(request);
    } finally {
      finishAction(action);
    }
  };

  const startLogin = async () => {
    const cloudAccount = window.radar.cloudAccount;
    if (cloudAccount === undefined || pendingAction !== null) return;
    const request = ++sequence.current;
    setPendingAction("login");
    try {
      const result = await cloudAccount.startLogin();
      if (mounted.current && sequence.current === request) {
        setAccount((current) => ({
          ...current,
          status: result.status === "unavailable" ? "unavailable" : "authorizing",
          error: null,
        }));
      }
    } catch {
      applyFailure(request);
    } finally {
      finishAction("login");
    }
  };

  const cancelLogin = () => {
    const cloudAccount = window.radar.cloudAccount;
    if (cloudAccount !== undefined) void runSnapshotAction("cancel", () => cloudAccount.cancelLogin());
  };
  const refresh = () => {
    const cloudAccount = window.radar.cloudAccount;
    if (cloudAccount !== undefined) void runSnapshotAction("refresh", () => cloudAccount.refresh());
  };
  const logout = () => {
    const cloudAccount = window.radar.cloudAccount;
    if (cloudAccount !== undefined) void runSnapshotAction("logout", () => cloudAccount.logout());
  };

  const statusText = account.status === "signed-out"
    ? "尚未登录"
    : account.status === "authorizing"
      ? "请在浏览器完成登录"
      : account.status === "authenticated"
        ? "已登录"
        : account.status === "offline-cached"
          ? "离线（上次同步）"
          : account.status === "expired"
            ? "登录已过期，请重新登录"
            : unavailableStatusText(account.error);
  const busy = pendingAction !== null;

  return (
    <section className="software-account" aria-labelledby="software-account-heading">
      <header className="settings-header">
        <h2 id="software-account-heading">软件账号</h2>
        <p>用于视频灵感雷达身份与会员能力；平台登录和本地数据不会上传。</p>
      </header>
      <article className="software-account-card">
        <div className="software-account-card__identity">
          {account.profile !== null ? (
            <>
              <span className="software-account-avatar" aria-hidden="true">
                {profileInitials(account.profile.displayName)}
              </span>
              <div>
                <h3>{account.profile.displayName}</h3>
                <p>{account.profile.maskedEmail}</p>
                <span className="software-account-plan">免费版</span>
              </div>
            </>
          ) : (
            <div>
              <h3>视频灵感雷达账号</h3>
              <p>登录后可查看账号资料和可用能力。</p>
            </div>
          )}
        </div>
        <p className={`software-account-status software-account-status--${account.status}`} role="status">
          {statusText}
        </p>
        {account.persistence === "memory-only" && account.status === "authenticated" ? (
          <p className="software-account-persistence">本次登录不会在退出应用后保留</p>
        ) : null}
        <div className="software-account-actions">
          {account.status === "signed-out" ? (
            <button className="primary-button" type="button" disabled={busy} onClick={() => void startLogin()}>
              登录视频灵感雷达
            </button>
          ) : account.status === "authorizing" ? (
            <button className="secondary-button" type="button" disabled={busy} onClick={cancelLogin}>
              取消登录
            </button>
          ) : account.status === "expired" ? (
            <button className="primary-button" type="button" disabled={busy} onClick={() => void startLogin()}>
              重新登录
            </button>
          ) : account.status === "unavailable" ? (
            <button className="secondary-button" type="button" aria-label="重试软件账号" disabled={!bridgeAvailable || busy} onClick={refresh}>
              重试
            </button>
          ) : (
            <>
              <button className="secondary-button" type="button" disabled={busy} onClick={refresh}>
                刷新软件账号
              </button>
              <button className="secondary-button" type="button" disabled={busy} onClick={logout}>
                退出软件账号
              </button>
            </>
          )}
        </div>
      </article>
    </section>
  );
}
