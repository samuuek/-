import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchFilters } from "../../domain/video";
import { SearchControls } from "../search/SearchControls";
import { PlatformAccounts, usePlatformAccountStatuses } from "./PlatformAccounts";

const searchFilters: SearchFilters = {
  platforms: ["douyin", "xiaohongshu"],
  maxFollowers: 50_000,
  minLikes: 10_000,
  minLikeFollowerRatio: 0.3,
  publishedWithinDays: 7,
  perPlatformLimit: 50,
};

function AccountAwareSearchControls() {
  const accountState = usePlatformAccountStatuses();
  return <SearchControls
    searchText="职场成长"
    onSearchTextChange={vi.fn()}
    filters={searchFilters}
    onFiltersChange={vi.fn()}
    running={false}
    onStart={vi.fn()}
    onCancel={vi.fn()}
    platformStatuses={accountState.statuses}
    platformStatusesLoaded={accountState.loaded}
  />;
}

function installAccountApi() {
  const statuses = {
    douyin: "authenticated" as const,
    xiaohongshu: "logged-out" as const,
  };
  const accounts = {
    getStatus: vi.fn(async (platform: "douyin" | "xiaohongshu") => statuses[platform]),
    openLogin: vi.fn(async () => "verification-required" as const),
    clearSession: vi.fn(async () => undefined),
  };
  Object.defineProperty(window, "radar", {
    configurable: true,
    value: { accounts },
  });
  return accounts;
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "radar");
  vi.useRealTimers();
});

describe("PlatformAccounts", () => {
  it("shows each account independently with the action appropriate to its status", async () => {
    installAccountApi();

    render(<PlatformAccounts />);

    await waitFor(() => {
      expect(screen.getByText("小红书 未登录")).toBeVisible();
      expect(screen.getByText("抖音 已登录")).toBeVisible();
    });
    expect(screen.getByRole("button", { name: "抖音 重新登录" })).toBeVisible();
    expect(screen.getByRole("button", { name: "抖音 退出登录" })).toBeVisible();
    expect(screen.getByRole("button", { name: "小红书 扫码登录" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "小红书 退出登录" })).not.toBeInTheDocument();
  });

  it("opens and clears only the selected platform account", async () => {
    const accounts = installAccountApi();
    const user = userEvent.setup();
    render(<PlatformAccounts />);

    await user.click(await screen.findByRole("button", { name: "小红书 扫码登录" }));
    expect(accounts.openLogin).toHaveBeenCalledWith("xiaohongshu");
    expect(await screen.findByText("小红书 等待验证")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "抖音 退出登录" }));
    expect(accounts.clearSession).toHaveBeenCalledWith("douyin");
    expect(await screen.findByText("抖音 未登录")).toBeVisible();
    expect(screen.getByText("小红书 等待验证")).toBeVisible();
  });

  it("fails closed when the accounts bridge is unavailable", async () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {},
    });

    render(<PlatformAccounts />);

    expect(await screen.findByText("账号服务不可用")).toBeVisible();
    expect(screen.getByText("抖音 未登录")).toBeVisible();
    expect(screen.getByText("小红书 未登录")).toBeVisible();
    expect(screen.getByRole("button", { name: "抖音 扫码登录" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "小红书 扫码登录" })).toBeDisabled();
  });
});

describe("authenticated search platform availability", () => {
  it("clears stale authentication when a later account poll fails", async () => {
    vi.useFakeTimers();
    const getStatus = vi.fn()
      .mockResolvedValueOnce("authenticated")
      .mockResolvedValueOnce("authenticated")
      .mockRejectedValue(new Error("account IPC unavailable"));
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        accounts: {
          getStatus,
          openLogin: vi.fn(),
          clearSession: vi.fn(),
        },
      },
    });
    render(<AccountAwareSearchControls />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByLabelText("抖音")).toBeEnabled();
    expect(screen.getByLabelText("小红书")).toBeEnabled();

    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });

    expect(screen.getByLabelText("抖音")).toBeDisabled();
    expect(screen.getByLabelText("小红书")).toBeDisabled();
    expect(screen.getByRole("button", { name: "开始搜索" })).toBeDisabled();
  });

  it("defaults both platforms to visible and disabled without account status", () => {
    render(<SearchControls
      searchText="职场成长"
      onSearchTextChange={vi.fn()}
      filters={searchFilters}
      onFiltersChange={vi.fn()}
      running={false}
      onStart={vi.fn()}
      onCancel={vi.fn()}
    />);

    expect(screen.getByLabelText("抖音")).toBeDisabled();
    expect(screen.getByLabelText("小红书")).toBeDisabled();
    expect(screen.getByRole("button", { name: "开始搜索" })).toBeDisabled();
  });

  it("keeps logged-out platforms visible but disabled", () => {
    const onFiltersChange = vi.fn();
    const filters: SearchFilters = {
      platforms: ["douyin", "xiaohongshu"],
      maxFollowers: 50_000,
      minLikes: 10_000,
      minLikeFollowerRatio: 0.3,
      publishedWithinDays: 7,
      perPlatformLimit: 50,
    };
    render(<SearchControls
      searchText="职场成长"
      onSearchTextChange={vi.fn()}
      filters={filters}
      onFiltersChange={onFiltersChange}
      running={false}
      onStart={vi.fn()}
      onCancel={vi.fn()}
      platformStatuses={{ douyin: "authenticated", xiaohongshu: "logged-out" }}
    />);

    expect(screen.getByLabelText("抖音")).toBeEnabled();
    expect(screen.getByLabelText("小红书")).toBeVisible();
    expect(screen.getByLabelText("小红书")).toBeDisabled();
    expect(onFiltersChange).toHaveBeenCalledWith({ platforms: ["douyin"] });
  });
});
