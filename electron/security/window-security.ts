import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { shell } from "electron";

const OFFICIAL_PLATFORM_HOSTS = ["douyin.com", "xiaohongshu.com"] as const;

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function sameRendererDocument(candidateValue: string, expectedValue: string): boolean {
  const candidate = parseUrl(candidateValue);
  const expected = parseUrl(expectedValue);
  if (candidate === null || expected === null || candidate.protocol !== expected.protocol) return false;

  if (expected.protocol === "file:") {
    return candidate.host === expected.host && candidate.pathname === expected.pathname;
  }

  return candidate.origin === expected.origin && candidate.pathname === expected.pathname;
}

export function isOfficialPlatformUrl(value: string): boolean {
  const parsed = parseUrl(value);
  if (parsed === null || parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  return OFFICIAL_PLATFORM_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

function contentSecurityPolicy(rendererUrl: string): string {
  const parsed = parseUrl(rendererUrl);
  const websocketOrigin = parsed?.protocol === "http:"
    ? ` ws://${parsed.host}`
    : "";
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${websocketOrigin}`,
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function configureWindowSecurity(
  window: BrowserWindow,
  rendererUrl: string,
  openExternal: (url: string) => Promise<unknown> = shell.openExternal,
): void {
  const openApprovedExternal = (url: string) => {
    if (isOfficialPlatformUrl(url)) void openExternal(url);
  };

  window.webContents.setWindowOpenHandler(({ url }) => {
    openApprovedExternal(url);
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (sameRendererDocument(url, rendererUrl)) return;
    event.preventDefault();
    openApprovedExternal(url);
  });

  const policy = contentSecurityPolicy(rendererUrl);
  window.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [policy],
      },
    });
  });
}

export function isTrustedApplicationFrame(
  event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">,
  window: BrowserWindow | null,
  rendererUrl: string,
): boolean {
  if (window === null) return false;
  return event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame
    && sameRendererDocument(event.senderFrame.url, rendererUrl);
}
