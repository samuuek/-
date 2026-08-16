import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
  it("shows the product name and search navigation", () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: "视频灵感雷达" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "主导航" })).toBeVisible();
    expect(screen.getByRole("link", { name: "热门发现" })).toBeVisible();
    expect(screen.getByRole("link", { name: "主题搜索" })).toBeVisible();
  });
});
