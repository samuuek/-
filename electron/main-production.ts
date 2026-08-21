import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createLocalAsrRuntime } from "./ai/local-asr-runtime";
import { ModelRuntime } from "./ai/model-runtime";
import { TempMediaLease } from "./ai/temp-media-lease";
import { TranscriptSourceResolverImpl } from "./ai/transcript-source-resolver";
import { createWindowsExactChildTreeTerminator } from "./ai/windows-process-tree-terminator";
import { BrowserPolicy, isRetryablePlaywrightNavigationError } from "./browser/browser-policy";
import { SessionManager, launchPlaywrightPersistentContext } from "./browser/session-manager";
import { openDatabase } from "./db/database";
import { ExportRepository } from "./db/export-repository";
import { TrendingRepository } from "./db/trending-repository";
import { VideoRepository } from "./db/video-repository";
import { createExportInputLoader } from "./export/export-data-source";
import { ExportService } from "./export/export-service";
import { registerAccountIpc } from "./ipc/account-ipc";
import { CLOUD_ACCOUNT_CHANNELS, registerCloudAccountIpc } from "./ipc/cloud-account-ipc";
import { registerAnalysisIpc, type AnalysisIpcLifecycle } from "./ipc/analysis-ipc";
import { registerExportIpc, type ExportIpcLifecycle } from "./ipc/export-ipc";
import { registerSearchIpc, type SearchIpcLifecycle } from "./ipc/search-ipc";
import { registerTrendingIpc, type TrendingIpcLifecycle } from "./ipc/trending-ipc";
import { applicationLogger } from "./logging/redacting-logger";
import {
  createApplicationShutdown,
  createApplicationStartupLifecycle,
  initializeCloudAccountApplication,
  startSingleInstanceApplication,
} from "./main-runtime";
import { configureWindowSecurity, isTrustedApplicationFrame } from "./security/window-security";
import {
  createRendererWindowLifecycle,
  RENDERER_READY_CHANNEL,
  type RendererWindowLifecycle,
} from "./renderer-window";
import { CredentialStore } from "./security/credential-store";
import { CloudAccountService } from "./cloud/cloud-account-service";
import { createCloudAccountRuntime, type CloudAccountRuntime } from "./cloud/cloud-account-runtime";
import { CloudHttpClient } from "./cloud/cloud-http-client";
import { loadCloudAccountProductionConfig } from "./cloud/cloud-account-production-config";
import { CloudTokenStore } from "./cloud/cloud-token-store";
import { DouyinConnector } from "../src/connectors/douyin/douyin-connector";
import { DouyinTrendingConnector } from "../src/connectors/douyin/douyin-trending";
import { XiaohongshuConnector } from "../src/connectors/xiaohongshu/xiaohongshu-connector";
import { XiaohongshuTrendingConnector } from "../src/connectors/xiaohongshu/xiaohongshu-trending";
import { AnalysisService } from "../src/services/analysis-service";
import { SearchService } from "../src/services/search-service";
import { TrendingService } from "../src/services/trending-service";

const cloudAccountRuntimeState: { current: CloudAccountRuntime | null } = { current: null };
let stopCloudAccountIpc = (): void => undefined;

function startPrimaryInstance(): void {
const startupLifecycle = createApplicationStartupLifecycle();
const requestedUserDataDirectory = app.commandLine.getSwitchValue("user-data-dir").trim();
const applicationUserDataDirectory = requestedUserDataDirectory === ""
  ? path.join(app.getPath("appData"), "video-inspiration-radar")
  : path.resolve(requestedUserDataDirectory);
app.setPath("userData", applicationUserDataDirectory);
mkdirSync(applicationUserDataDirectory, { recursive: true });

const database = openDatabase(path.join(applicationUserDataDirectory, "video-inspiration-radar.sqlite"));
const repository = new VideoRepository(database);
const trendingRepository = new TrendingRepository(database);
const exportRepository = new ExportRepository(database);
const rendererFilePath = path.join(__dirname, "..", "renderer", "index.html");
const rendererUrl = app.isPackaged ? pathToFileURL(rendererFilePath).toString() : "http://localhost:5173/";
let applicationWindow: BrowserWindow | null = null;
let searchIpcLifecycle: SearchIpcLifecycle | null = null;
let trendingIpcLifecycle: TrendingIpcLifecycle | null = null;
let analysisIpcLifecycle: AnalysisIpcLifecycle | null = null;
let exportIpcLifecycle: ExportIpcLifecycle | null = null;
let sessionManager: SessionManager | null = null;

function createWindow() {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });
  applicationWindow = window;
  let rendererLifecycle: RendererWindowLifecycle | null = null;
  const onRendererReady = (event: Electron.IpcMainEvent) => {
    if (isTrustedApplicationFrame(event, window, rendererUrl)) rendererLifecycle?.markReady();
  };
  ipcMain.on(RENDERER_READY_CHANNEL, onRendererReady);
  window.on("closed", () => {
    ipcMain.removeListener(RENDERER_READY_CHANNEL, onRendererReady);
    rendererLifecycle?.dispose();
    if (applicationWindow === window) applicationWindow = null;
  });
  configureWindowSecurity(window, rendererUrl);
  rendererLifecycle = createRendererWindowLifecycle({
    window,
    load: () => app.isPackaged
      ? window.loadFile(rendererFilePath)
      : window.loadURL(rendererUrl),
  });
}

void initializeCloudAccountApplication({
  lifecycle: startupLifecycle,
  whenReady: () => app.whenReady(),
  createService: () => {
    const config = loadCloudAccountProductionConfig();
    const tokenStore = new CloudTokenStore({
      filePath: path.join(applicationUserDataDirectory, "cloud-account.bin"),
      safeStorage,
    });
    return new CloudAccountService({
      config,
      httpClient: new CloudHttpClient({ config, fetch: globalThis.fetch }),
      tokenStore,
      openBrowser: (url) => shell.openExternal(url),
      randomBytes,
      nowMs: Date.now,
    });
  },
  createRuntime: (service) => {
    const runtime = createCloudAccountRuntime({
      service,
      focusWindow: () => {
        if (applicationWindow === null) return;
        if (applicationWindow.isMinimized()) applicationWindow.restore();
        applicationWindow.focus();
      },
    });
    cloudAccountRuntimeState.current = runtime;
    return runtime;
  },
  registerIpc: (service) => {
    const unsubscribe = registerCloudAccountIpc({
      ipcMain,
      service,
      isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
    });
    let stopped = false;
    stopCloudAccountIpc = () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      for (const channel of [
        CLOUD_ACCOUNT_CHANNELS.snapshot,
        CLOUD_ACCOUNT_CHANNELS.startLogin,
        CLOUD_ACCOUNT_CHANNELS.cancelLogin,
        CLOUD_ACCOUNT_CHANNELS.refresh,
        CLOUD_ACCOUNT_CHANNELS.logout,
      ]) ipcMain.removeHandler(channel);
    };
    return stopCloudAccountIpc;
  },
  initializeLocalRuntime: async (signal) => {
  await TempMediaLease.cleanupExpired({ maxAgeMs: 24 * 60 * 60 * 1_000 });
  if (signal.aborted) return;
  const browserPolicy = new BrowserPolicy({ isRetryableNavigationError: isRetryablePlaywrightNavigationError });
  sessionManager = new SessionManager({
    userDataDirectory: applicationUserDataDirectory,
    credentialStore: new CredentialStore({
      filePath: path.join(applicationUserDataDirectory, "account-metadata.bin"),
      safeStorage,
    }),
    launchPersistentContext: launchPlaywrightPersistentContext,
  });
  const searchService = new SearchService([
    new DouyinConnector({ sessionManager, browserPolicy }),
    new XiaohongshuConnector({ sessionManager, browserPolicy }),
  ], repository);
  registerAccountIpc({
    ipcMain,
    sessionManager,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  searchIpcLifecycle = registerSearchIpc({
    ipcMain,
    searchService,
    repository,
    sessionManager,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  const trendingService = new TrendingService([
    new DouyinTrendingConnector({ sessionManager, browserPolicy }),
    new XiaohongshuTrendingConnector({ sessionManager, browserPolicy }),
  ], trendingRepository, repository);
  trendingIpcLifecycle = registerTrendingIpc({
    ipcMain,
    service: trendingService,
    repository: trendingRepository,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  const modelRuntime = new ModelRuntime({
    endpoint: "http://127.0.0.1:11434",
    storageDirectory: path.join(app.getPath("home"), ".ollama", "models"),
    logger: applicationLogger,
    isInstalled: async () => {
      try {
        await access(path.join(process.env.LOCALAPPDATA ?? app.getPath("home"), "Programs", "Ollama", "ollama.exe"));
        return true;
      } catch {
        return false;
      }
    },
  });
  const systemRoot = process.env.SystemRoot;
  const localAsrRuntime = systemRoot === undefined
    ? null
    : await createLocalAsrRuntime({
        userDataDirectory: applicationUserDataDirectory,
        processTreeTerminator: createWindowsExactChildTreeTerminator({ systemRoot }),
        logger: applicationLogger,
      });
  if (signal.aborted) return;
  const analysisService = new AnalysisService({
    repository,
    modelRuntime,
    modelIdentifier: modelRuntime.configuration().selectedModel,
    transcriptSourceResolver: new TranscriptSourceResolverImpl({ sessionManager, localAsr: localAsrRuntime?.asr }),
  });
  analysisIpcLifecycle = registerAnalysisIpc({
    ipcMain,
    runtime: modelRuntime,
    service: analysisService,
    repository,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  const exportService = new ExportService({
    loadInput: createExportInputLoader({ videoRepository: repository, trendingRepository }),
    historyStore: exportRepository,
    showSaveDialog: async (defaultFilename) => {
      const options = {
        title: "导出 Excel",
        defaultPath: defaultFilename,
        filters: [{ name: "Excel 工作簿", extensions: ["xlsx"] }],
        properties: ["createDirectory", "showOverwriteConfirmation"] as Array<"createDirectory" | "showOverwriteConfirmation">,
      };
      return applicationWindow === null ? dialog.showSaveDialog(options) : dialog.showSaveDialog(applicationWindow, options);
    },
  });
  exportIpcLifecycle = registerExportIpc({
    ipcMain,
    service: exportService,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  },
  createWindow,
}).then(() => {
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

function ignoreCleanupFailure(operation: () => Promise<void>): Promise<void> {
  try { return operation().then(() => undefined, () => undefined); }
  catch { return Promise.resolve(); }
}

app.on("window-all-closed", () => {
  if (process.platform === "darwin") return;
  void (async () => {
    const analysisShutdown = ignoreCleanupFailure(() => analysisIpcLifecycle?.shutdown() ?? Promise.resolve());
    const exportIdle = ignoreCleanupFailure(() => exportIpcLifecycle?.waitForIdle() ?? Promise.resolve());
    await (searchIpcLifecycle?.waitForIdle() ?? Promise.resolve());
    await (trendingIpcLifecycle?.waitForIdle() ?? Promise.resolve());
    await analysisShutdown;
    await exportIdle;
    if (BrowserWindow.getAllWindows().length === 0) app.quit();
  })();
});

const shutdownApplication = createApplicationShutdown({
  shutdownStartup: () => startupLifecycle.shutdown(),
  stopCloudIpc: () => stopCloudAccountIpc(),
  shutdownCloud: () => cloudAccountRuntimeState.current?.shutdown() ?? Promise.resolve(),
  shutdownSearch: () => searchIpcLifecycle?.shutdown() ?? Promise.resolve(),
  shutdownTrending: () => trendingIpcLifecycle?.shutdown() ?? Promise.resolve(),
  shutdownAnalysis: () => analysisIpcLifecycle?.shutdown() ?? Promise.resolve(),
  shutdownExport: () => exportIpcLifecycle?.shutdown() ?? Promise.resolve(),
  closeSessions: () => sessionManager?.closeAll() ?? Promise.resolve(),
  closeDatabase: () => database.close(),
  quit: () => app.quit(),
});
app.on("before-quit", (event) => {
  void shutdownApplication(event);
});
}

startSingleInstanceApplication({
  app,
  routeSecondInstance: (argv) => cloudAccountRuntimeState.current?.routeSecondInstance(argv),
  startPrimaryInstance,
});
