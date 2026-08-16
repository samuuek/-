import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
  afterEach(cleanup);
  it("shows the product name and search navigation", () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        search: {
          start: async () => ({ jobId: "00000000-0000-4000-8000-000000000000" }),
          cancel: async () => ({ cancelled: true }),
          listResults: async () => ({ items: [], total: 0 }),
          onProgress: () => () => undefined,
        },
      },
    });

    render(<App />);

    expect(screen.getByRole("heading", { name: "视频灵感雷达" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "主导航" })).toBeVisible();
    expect(screen.getByRole("link", { name: "热门发现" })).toBeVisible();
    expect(screen.getByRole("link", { name: "主题搜索" })).toBeVisible();
    expect(screen.getByLabelText("主题或 #话题")).toBeVisible();
  });

  it("opens platform account settings from the main navigation", async () => {
    Object.defineProperty(window, "radar", {
      configurable: true,
      value: {
        accounts: {
          getStatus: async () => "logged-out",
          openLogin: async () => "verification-required",
          clearSession: async () => undefined,
        },
        search: {
          start: async () => ({ status: "started", jobId: "00000000-0000-4000-8000-000000000000" }),
          cancel: async () => ({ cancelled: true }),
          listResults: async () => ({ items: [], total: 0 }),
          onProgress: () => () => undefined,
        },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("link", { name: "平台与模型设置" }));

    expect(screen.getByRole("heading", { name: "平台账号" })).toBeVisible();
    expect(screen.getByText("抖音 未登录")).toBeVisible();
    expect(screen.getByText("小红书 未登录")).toBeVisible();
  });
});
