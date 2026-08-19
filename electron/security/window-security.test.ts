import { describe, expect, it, vi } from "vitest";
import {
  configureWindowSecurity,
  isOfficialPlatformUrl,
  isTrustedApplicationFrame,
} from "./window-security";

interface CapturedWindowHandlers {
  open?: (details: { url: string }) => { action: "deny" };
  navigate?: (event: { preventDefault(): void }, url: string) => void;
  headers?: (
    details: { responseHeaders?: Record<string, string[]> },
    callback: (response: { responseHeaders: Record<string, string[]> }) => void,
  ) => void;
}

function fakeWindow(handlers: CapturedWindowHandlers) {
  const mainFrame = { url: "file:///C:/app/dist/renderer/index.html" };
  const webContents = {
    mainFrame,
    setWindowOpenHandler(handler: CapturedWindowHandlers["open"]) {
      handlers.open = handler;
    },
    on(event: string, handler: CapturedWindowHandlers["navigate"]) {
      if (event === "will-navigate") handlers.navigate = handler;
    },
    session: {
      webRequest: {
        onHeadersReceived(handler: CapturedWindowHandlers["headers"]) {
          handlers.headers = handler;
        },
      },
    },
  };
  return { webContents };
}

describe("Electron window security", () => {
  it("allows only HTTPS official Douyin and Xiaohongshu hosts externally", () => {
    expect(isOfficialPlatformUrl("https://www.douyin.com/video/123")).toBe(true);
    expect(isOfficialPlatformUrl("https://creator.xiaohongshu.com/publish")).toBe(true);
    expect(isOfficialPlatformUrl("http://www.douyin.com/video/123")).toBe(false);
    expect(isOfficialPlatformUrl("https://douyin.com.evil.example/video/123")).toBe(false);
    expect(isOfficialPlatformUrl("https://example.com/?next=https://www.xiaohongshu.com")).toBe(false);
    expect(isOfficialPlatformUrl("not a URL")).toBe(false);
  });

  it("denies renderer windows, opens approved links externally, and blocks unexpected navigation", () => {
    const handlers: CapturedWindowHandlers = {};
    const window = fakeWindow(handlers);
    const openExternal = vi.fn().mockResolvedValue(undefined);
    configureWindowSecurity(
      window as never,
      "file:///C:/app/dist/renderer/index.html",
      openExternal,
    );

    expect(handlers.open?.({ url: "https://www.douyin.com/video/123" })).toEqual({ action: "deny" });
    expect(handlers.open?.({ url: "https://malicious.example/" })).toEqual({ action: "deny" });
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith("https://www.douyin.com/video/123");

    const allowedEvent = { preventDefault: vi.fn() };
    handlers.navigate?.(allowedEvent, "file:///C:/app/dist/renderer/index.html#results");
    expect(allowedEvent.preventDefault).not.toHaveBeenCalled();

    const externalEvent = { preventDefault: vi.fn() };
    handlers.navigate?.(externalEvent, "https://www.xiaohongshu.com/explore/123");
    expect(externalEvent.preventDefault).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenLastCalledWith("https://www.xiaohongshu.com/explore/123");

    const unexpectedEvent = { preventDefault: vi.fn() };
    handlers.navigate?.(unexpectedEvent, "https://malicious.example/");
    expect(unexpectedEvent.preventDefault).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenCalledTimes(2);
  });

  it("adds a restrictive content security policy to renderer responses", () => {
    const handlers: CapturedWindowHandlers = {};
    configureWindowSecurity(
      fakeWindow(handlers) as never,
      "http://localhost:5173/",
      () => Promise.resolve(),
    );
    let responseHeaders: Record<string, string[]> | undefined;

    handlers.headers?.({ responseHeaders: { Existing: ["value"] } }, (response) => {
      responseHeaders = response.responseHeaders;
    });

    const policy = responseHeaders?.["Content-Security-Policy"]?.[0];
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-src 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).toContain("connect-src 'self' ws://localhost:5173");
  });

  it("trusts only the intended main application frame", () => {
    const handlers: CapturedWindowHandlers = {};
    const window = fakeWindow(handlers);
    const sender = window.webContents;

    expect(isTrustedApplicationFrame(
      { sender, senderFrame: sender.mainFrame } as never,
      window as never,
      "file:///C:/app/dist/renderer/index.html",
    )).toBe(true);
    expect(isTrustedApplicationFrame(
      { sender, senderFrame: { url: "file:///C:/app/dist/renderer/index.html" } } as never,
      window as never,
      "file:///C:/app/dist/renderer/index.html",
    )).toBe(false);
    sender.mainFrame.url = "https://malicious.example/";
    expect(isTrustedApplicationFrame(
      { sender, senderFrame: sender.mainFrame } as never,
      window as never,
      "file:///C:/app/dist/renderer/index.html",
    )).toBe(false);
  });
});
