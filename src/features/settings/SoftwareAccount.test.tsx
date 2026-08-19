import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudAccountSnapshot } from "../../types/radar-api";
import { SoftwareAccount } from "./SoftwareAccount";

const profile = {
  id: "user_Account1",
  displayName: "灵感用户",
  maskedEmail: "u***@example.com",
  plan: "free" as const,
  capabilities: ["cloudAccountV1"] as ["cloudAccountV1"],
  updatedAt: "2026-08-18T08:00:00.000Z",
};

function snapshot(
  status: CloudAccountSnapshot["status"],
  accountProfile: CloudAccountSnapshot["profile"] = null,
): CloudAccountSnapshot {
  return { status, profile: accountProfile, persistence: "encrypted", error: null };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function installCloudApi(initial: CloudAccountSnapshot | Promise<CloudAccountSnapshot>) {
  let listener: ((next: CloudAccountSnapshot) => void) | null = null;
  const cleanupListener = vi.fn(() => { listener = null; });
  const cloudAccount = {
    snapshot: vi.fn(async () => initial),
    startLogin: vi.fn(async () => ({ status: "browser-opened" as const })),
    cancelLogin: vi.fn(async () => snapshot("signed-out")),
    refresh: vi.fn(async () => snapshot("authenticated", profile)),
    logout: vi.fn(async () => snapshot("signed-out")),
    onProgress: vi.fn((progressListener: (next: CloudAccountSnapshot) => void) => {
      listener = progressListener;
      return cleanupListener;
    }),
  };
  Object.defineProperty(window, "radar", { configurable: true, value: { cloudAccount } });
  return {
    cloudAccount,
    cleanupListener,
    progress: (next: CloudAccountSnapshot) => listener?.(next),
  };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "radar");
});

describe("SoftwareAccount", () => {
  it.each([
    [snapshot("signed-out"), "登录视频灵感雷达"],
    [snapshot("authorizing"), "请在浏览器完成登录"],
    [snapshot("authenticated", profile), "已登录"],
    [snapshot("offline-cached", profile), "离线（上次同步）"],
    [snapshot("expired"), "登录已过期，请重新登录"],
    [snapshot("unavailable"), "软件账号服务暂时不可用"],
  ] as const)("renders the %s state", async (initial, visibleCopy) => {
    installCloudApi(initial);
    render(<SoftwareAccount />);

    expect(await screen.findByText(visibleCopy)).toBeVisible();
    expect(screen.getByRole("heading", { name: "软件账号" })).toBeVisible();
    if (initial.profile !== null) {
      expect(screen.getByRole("heading", { name: "灵感用户" })).toBeVisible();
      expect(screen.getByText("u***@example.com")).toBeVisible();
      expect(screen.getByText("免费版")).toBeVisible();
    }
  });

  it("fails closed when the cloud bridge is absent", async () => {
    Object.defineProperty(window, "radar", { configurable: true, value: {} });

    render(<SoftwareAccount />);

    expect(await screen.findByText("软件账号服务暂时不可用")).toBeVisible();
    expect(screen.getByRole("button", { name: "重试软件账号" })).toBeDisabled();
  });

  it.each([
    ["Cloud service is unavailable", "云端账号接口暂时不可用"],
    ["Cloud token service is unavailable", "登录令牌服务暂时不可用"],
    ["Cloud profile service is unavailable", "账号资料服务暂时不可用"],
    ["Cloud sign-in could not be completed", "登录流程未能完成"],
  ])("shows a sanitized unavailable category for %s", async (error, visibleCopy) => {
    installCloudApi({
      ...snapshot("unavailable"),
      error,
    });

    render(<SoftwareAccount />);

    expect(await screen.findByText(visibleCopy)).toBeVisible();
  });

  it("subscribes before requesting the initial snapshot and ignores a late initial response", async () => {
    const initial = deferred<CloudAccountSnapshot>();
    const { cloudAccount, progress, cleanupListener } = installCloudApi(initial.promise);
    const { unmount } = render(<SoftwareAccount />);

    expect(cloudAccount.onProgress).toHaveBeenCalledOnce();
    expect(cloudAccount.snapshot).toHaveBeenCalledOnce();
    expect(cloudAccount.onProgress.mock.invocationCallOrder[0]).toBeLessThan(cloudAccount.snapshot.mock.invocationCallOrder[0]);

    act(() => progress(snapshot("authenticated", profile)));
    expect(await screen.findByRole("heading", { name: "灵感用户" })).toBeVisible();

    await act(async () => initial.resolve(snapshot("signed-out")));
    expect(screen.getByRole("heading", { name: "灵感用户" })).toBeVisible();
    expect(screen.queryByText("登录视频灵感雷达")).not.toBeInTheDocument();

    unmount();
    expect(cleanupListener).toHaveBeenCalledOnce();
  });

  it("starts login once while the action is pending", async () => {
    const pending = deferred<{ status: "browser-opened" }>();
    const { cloudAccount } = installCloudApi(snapshot("signed-out"));
    cloudAccount.startLogin.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup();
    render(<SoftwareAccount />);
    const login = await screen.findByRole("button", { name: "登录视频灵感雷达" });

    await user.click(login);
    expect(login).toBeDisabled();
    await user.click(login);
    expect(cloudAccount.startLogin).toHaveBeenCalledOnce();

    await act(async () => pending.resolve({ status: "browser-opened" }));
    expect(await screen.findByText("请在浏览器完成登录")).toBeVisible();
  });

  it.each([
    ["authorizing", "取消登录", "cancelLogin", snapshot("signed-out"), "登录视频灵感雷达"],
    ["offline-cached", "刷新软件账号", "refresh", snapshot("authenticated", profile), "已登录"],
    ["authenticated", "退出软件账号", "logout", snapshot("signed-out"), "登录视频灵感雷达"],
  ] as const)("runs the %s action", async (status, buttonName, method, result, visibleCopy) => {
    const initial = status === "offline-cached" || status === "authenticated" ? snapshot(status, profile) : snapshot(status);
    const { cloudAccount } = installCloudApi(initial);
    cloudAccount[method].mockResolvedValueOnce(result as never);
    const user = userEvent.setup();
    render(<SoftwareAccount />);

    await user.click(await screen.findByRole("button", { name: buttonName }));

    expect(cloudAccount[method]).toHaveBeenCalledOnce();
    expect(await screen.findByText(visibleCopy)).toBeVisible();
  });

  it("keeps newer progress and its cached profile when an action response arrives late", async () => {
    const refresh = deferred<CloudAccountSnapshot>();
    const { cloudAccount, progress } = installCloudApi(snapshot("offline-cached", profile));
    cloudAccount.refresh.mockReturnValueOnce(refresh.promise);
    const user = userEvent.setup();
    render(<SoftwareAccount />);
    await user.click(await screen.findByRole("button", { name: "刷新软件账号" }));

    const newerProfile = { ...profile, displayName: "新资料" };
    act(() => progress(snapshot("authenticated", newerProfile)));
    expect(await screen.findByRole("heading", { name: "新资料" })).toBeVisible();

    await act(async () => refresh.resolve(snapshot("offline-cached", profile)));
    expect(screen.getByRole("heading", { name: "新资料" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "灵感用户" })).not.toBeInTheDocument();
  });

  it("retains cached profile details when progress reports a cloud outage", async () => {
    const { progress } = installCloudApi(snapshot("authenticated", profile));
    render(<SoftwareAccount />);
    expect(await screen.findByRole("heading", { name: "灵感用户" })).toBeVisible();

    act(() => progress(snapshot("unavailable", profile)));

    expect(screen.getByText("软件账号服务暂时不可用")).toBeVisible();
    expect(screen.getByRole("heading", { name: "灵感用户" })).toBeVisible();
    expect(screen.getByText("u***@example.com")).toBeVisible();
  });
});
