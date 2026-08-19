import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchRecoveryNotice } from "./SearchRecoveryNotice";

const verificationRecovery = {
  jobId: "00000000-0000-4000-8000-000000000000",
  platform: "douyin" as const,
  reason: "verification-required" as const,
  scanned: 7,
  matched: 4,
  preservedCount: 4,
  pageUrl: "https://www.douyin.com/search",
  diagnostic: "douyin-verification-required" as const,
  resumable: true,
};

describe("SearchRecoveryNotice", () => {
  afterEach(cleanup);

  it("shows a safe verification recovery summary and continue action", async () => {
    const onResume = vi.fn();
    const onOpenRecovery = vi.fn();
    const user = userEvent.setup();
    render(<SearchRecoveryNotice
      recovery={verificationRecovery}
      running={false}
      onResume={onResume}
      onOpenRecovery={onOpenRecovery}
    />);

    expect(screen.getByRole("heading", { name: "抖音搜索需要手动验证" })).toBeVisible();
    expect(screen.getByText("已保留 4 条符合条件的结果")).toBeVisible();
    expect(screen.getByText("安全诊断：douyin-verification-required")).toBeVisible();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开验证窗口" }));
    expect(onOpenRecovery).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "继续" }));
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("shows login-expired copy and disables continue while resuming", () => {
    render(<SearchRecoveryNotice
      recovery={{
        ...verificationRecovery,
        platform: "xiaohongshu",
        reason: "login-expired",
        pageUrl: null,
        diagnostic: "xiaohongshu-login-expired",
      }}
      running
      onResume={() => undefined}
      onOpenRecovery={() => undefined}
    />);

    expect(screen.getByRole("heading", { name: "小红书登录已失效" })).toBeVisible();
    expect(screen.getByRole("button", { name: "继续中…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "打开验证窗口" })).toBeEnabled();
  });

  it("never offers continue for a non-resumable diagnostic", () => {
    render(<SearchRecoveryNotice
      recovery={{
        ...verificationRecovery,
        reason: "unsupported-page",
        diagnostic: "douyin-search-card-selector-missing",
        resumable: false,
      }}
      running={false}
      onResume={() => undefined}
      onOpenRecovery={() => undefined}
    />);

    expect(screen.getByRole("heading", { name: "抖音搜索暂不可用" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "继续" })).not.toBeInTheDocument();
  });
});
