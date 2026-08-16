import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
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
});
