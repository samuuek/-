import { app, BrowserWindow, ipcMain, safeStorage } from "electron";
import { access } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openDatabase } from "./db/database";
import { VideoRepository } from "./db/video-repository";
import { registerSearchIpc } from "./ipc/search-ipc";
import { MockConnector } from "../src/connectors/mock-connector";
import type { PlatformConnector } from "../src/connectors/platform-connector";
import type { Platform, VideoRecord } from "../src/domain/video";
import { SearchService } from "../src/services/search-service";
import { configureWindowSecurity, isTrustedApplicationFrame } from "./security/window-security";
import { CredentialStore } from "./security/credential-store";
import { SessionManager, launchPlaywrightPersistentContext } from "./browser/session-manager";
import { registerAccountIpc } from "./ipc/account-ipc";
import {
  BrowserPolicy,
  isRetryablePlaywrightNavigationError,
} from "./browser/browser-policy";
import { DouyinConnector } from "../src/connectors/douyin/douyin-connector";
import { XiaohongshuConnector } from "../src/connectors/xiaohongshu/xiaohongshu-connector";
import {
  createApplicationShutdown,
  createWindowCloseHandler,
  initializePlatformRuntime,
} from "./main-runtime";
import type { SearchIpcLifecycle } from "./ipc/search-ipc";
import { TrendingRepository } from "./db/trending-repository";
import { registerTrendingIpc, type TrendingIpcLifecycle } from "./ipc/trending-ipc";
import type { TrendingConnector } from "../src/connectors/trending-connector";
import { DouyinTrendingConnector } from "../src/connectors/douyin/douyin-trending";
import { XiaohongshuTrendingConnector } from "../src/connectors/xiaohongshu/xiaohongshu-trending";
import { TrendingService } from "../src/services/trending-service";
import { ModelRuntime } from "./ai/model-runtime";
import { registerAnalysisIpc } from "./ipc/analysis-ipc";

const useMockConnectors = process.argv.includes("--mock-connectors");
type RuntimeSessionManager = Pick<
  SessionManager,
  "getStatus" | "openLogin" | "clearSession" | "getContext"
  | "retainRecoveryPage" | "claimRecoveryPage" | "focusRecoveryPage" | "closeAll"
>;

if (useMockConnectors && process.env.RADAR_E2E_DATA_DIR) {
  app.setPath("userData", process.env.RADAR_E2E_DATA_DIR);
}

function mockRecords(platform: Platform, count: number): VideoRecord[] {
  const platformName = platform === "douyin" ? "抖音" : "小红书";
  const now = Date.now();
  return Array.from({ length: count }, (_, index) => ({
    platform,
    platformVideoId: `${platform}-work-${String(index + 1).padStart(3, "0")}`,
    canonicalUrl: platform === "douyin"
      ? `https://www.douyin.com/video/${platform}-work-${index + 1}`
      : `https://www.xiaohongshu.com/explore/${platform}-work-${index + 1}`,
    authorPlatformId: `${platform}-author-${index + 1}`,
    authorName: `${platformName}职场研究员${index + 1}`,
    authorUrl: platform === "douyin"
      ? `https://www.douyin.com/user/${platform}-author-${index + 1}`
      : `https://www.xiaohongshu.com/user/profile/${platform}-author-${index + 1}`,
    title: index === 0 ? "拒绝无效加班的三句话" : `工作汇报的高赞表达 ${index + 1}`,
    body: "职场成长与工作汇报的公开内容示例",
    contentType: index % 2 === 0 ? "口播" : "图文",
    hashtags: ["职场成长", "工作汇报", `热门话题${index + 1}`],
    publishedAt: new Date(now - index * 86_400_000).toISOString(),
    followers: 30_000 + index * 500,
    likes: 18_000 + index * 120,
    comments: 860 + index * 9,
    collections: 1_200 + index * 10,
    shares: 540 + index * 4,
    capturedAt: new Date(now + index).toISOString(),
  }));
}

const database = openDatabase(path.join(app.getPath("userData"), "video-inspiration-radar.sqlite"));
const repository = new VideoRepository(database);
const trendingRepository = new TrendingRepository(database);
const rendererFilePath = path.join(__dirname, "..", "renderer", "index.html");
const rendererUrl = app.isPackaged || useMockConnectors
  ? pathToFileURL(rendererFilePath).toString()
  : "http://localhost:5173/";
let applicationWindow: BrowserWindow | null = null;
let searchIpcLifecycle: SearchIpcLifecycle | null = null;
let trendingIpcLifecycle: TrendingIpcLifecycle | null = null;
let runtimeSessionManager: RuntimeSessionManager | null = null;

function createWindow() {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.js")
    }
  });
  applicationWindow = window;
  window.on("closed", () => {
    if (applicationWindow === window) applicationWindow = null;
  });
  configureWindowSecurity(window, rendererUrl, useMockConnectors ? async () => undefined : undefined);

  if (app.isPackaged || useMockConnectors) {
    void window.loadFile(rendererFilePath);
  } else {
    void window.loadURL("http://localhost:5173");
  }
}

void app.whenReady().then(() => {
  const browserPolicy = new BrowserPolicy({
    isRetryableNavigationError: isRetryablePlaywrightNavigationError,
  });
  const runtime = initializePlatformRuntime<RuntimeSessionManager, PlatformConnector, SearchService>({
    useMockConnectors,
    createSessionManager: () => useMockConnectors
      ? {
          getStatus: async () => "authenticated" as const,
          openLogin: async () => "authenticated" as const,
          clearSession: async () => undefined,
          getContext: async () => null,
          retainRecoveryPage: async () => undefined,
          claimRecoveryPage: async () => null,
          focusRecoveryPage: async () => "opened-login" as const,
          closeAll: async () => undefined,
        }
      : new SessionManager({
          userDataDirectory: app.getPath("userData"),
          credentialStore: new CredentialStore({
            filePath: path.join(app.getPath("userData"), "account-metadata.bin"),
            safeStorage,
          }),
          launchPersistentContext: launchPlaywrightPersistentContext,
        }),
    createLiveConnectors: (sessionManager) => {
      return [
        new DouyinConnector({ sessionManager, browserPolicy }),
        new XiaohongshuConnector({ sessionManager, browserPolicy }),
      ];
    },
    createMockConnectors: () => [
      new MockConnector("douyin", mockRecords("douyin", 12), "authenticated", 100, {
        pauseOnceWhenQueryIncludes: "恢复验证",
        pauseAfterRecords: 2,
      }),
      new MockConnector("xiaohongshu", mockRecords("xiaohongshu", 12), "authenticated", 100),
    ],
    createSearchService: (connectors) => new SearchService(connectors, repository),
    registerAccountIpc: (sessionManager) => registerAccountIpc({
      ipcMain,
      sessionManager,
      isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
    }),
    registerSearchIpc: (searchService, sessionManager) => registerSearchIpc({
      ipcMain,
      searchService,
      repository,
      sessionManager,
      isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
    }),
  });
  searchIpcLifecycle = runtime.searchRuntime;
  runtimeSessionManager = runtime.sessionManager;
  const trendingConnectors: TrendingConnector[] = useMockConnectors
    ? (["douyin", "xiaohongshu"] as const).map((platform) => ({
        platform,
        version: `${platform}-mock-trending-v1`,
        async *discover(_request, signal) {
          for (const record of mockRecords(platform, 12)) {
            if (signal.aborted) {
              const error = new Error("Trending discovery aborted");
              error.name = "AbortError";
              throw error;
            }
            yield record;
          }
        },
      }))
    : [
        new DouyinTrendingConnector({ sessionManager: runtime.sessionManager, browserPolicy }),
        new XiaohongshuTrendingConnector({ sessionManager: runtime.sessionManager, browserPolicy }),
      ];
  const trendingService = new TrendingService(trendingConnectors, trendingRepository, repository);
  trendingIpcLifecycle = registerTrendingIpc({
    ipcMain,
    service: trendingService,
    repository: trendingRepository,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  const modelRuntime = new ModelRuntime({
    endpoint: "http://127.0.0.1:11434",
    storageDirectory: path.join(app.getPath("home"), ".ollama", "models"),
    isInstalled: async () => {
      try {
        await access(path.join(process.env.LOCALAPPDATA ?? app.getPath("home"), "Programs", "Ollama", "ollama.exe"));
        return true;
      } catch {
        return false;
      }
    },
  });
  registerAnalysisIpc({
    ipcMain,
    runtime: modelRuntime,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

const handleAllWindowsClosed = createWindowCloseHandler({
  platform: process.platform,
  waitForSearchIdle: () => searchIpcLifecycle?.waitForIdle() ?? Promise.resolve(),
  waitForTrendingIdle: () => trendingIpcLifecycle?.waitForIdle() ?? Promise.resolve(),
  hasOpenWindows: () => BrowserWindow.getAllWindows().length > 0,
  quit: () => app.quit(),
});

app.on("window-all-closed", () => {
  void handleAllWindowsClosed();
});

const shutdownApplication = createApplicationShutdown({
  shutdownSearch: () => searchIpcLifecycle?.shutdown() ?? Promise.resolve(),
  shutdownTrending: () => trendingIpcLifecycle?.shutdown() ?? Promise.resolve(),
  closeSessions: () => runtimeSessionManager?.closeAll() ?? Promise.resolve(),
  closeDatabase: () => database.close(),
  quit: () => app.quit(),
});

app.on("before-quit", (event) => {
  void shutdownApplication(event);
});
