import { app, BrowserWindow, dialog, ipcMain, safeStorage } from "electron";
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
import { registerAnalysisIpc, type AnalysisIpcLifecycle } from "./ipc/analysis-ipc";
import { registerExportIpc, type ExportIpcLifecycle } from "./ipc/export-ipc";
import { registerSearchIpc, type SearchIpcLifecycle } from "./ipc/search-ipc";
import { registerTrendingIpc, type TrendingIpcLifecycle } from "./ipc/trending-ipc";
import { applicationLogger } from "./logging/redacting-logger";
import { startSingleInstanceApplication } from "./main-runtime";
import { configureWindowSecurity, isTrustedApplicationFrame } from "./security/window-security";
import { CredentialStore } from "./security/credential-store";
import type { CloudAccountRuntime } from "./cloud/cloud-account-runtime";
import { DouyinConnector } from "../src/connectors/douyin/douyin-connector";
import { DouyinTrendingConnector } from "../src/connectors/douyin/douyin-trending";
import { XiaohongshuConnector } from "../src/connectors/xiaohongshu/xiaohongshu-connector";
import { XiaohongshuTrendingConnector } from "../src/connectors/xiaohongshu/xiaohongshu-trending";
import { AnalysisService } from "../src/services/analysis-service";
import { SearchService } from "../src/services/search-service";
import { TrendingService } from "../src/services/trending-service";

const cloudAccountRuntimeState: { current: CloudAccountRuntime | null } = { current: null };

function startPrimaryInstance(): void {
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
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });
  applicationWindow = window;
  window.on("closed", () => {
    if (applicationWindow === window) applicationWindow = null;
  });
  configureWindowSecurity(window, rendererUrl);
  if (app.isPackaged) void window.loadFile(rendererFilePath);
  else void window.loadURL(rendererUrl);
}

void app.whenReady().then(async () => {
  await TempMediaLease.cleanupExpired({ maxAgeMs: 24 * 60 * 60 * 1_000 });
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
  createWindow();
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

let shutdownPromise: Promise<void> | null = null;
let shutdownComplete = false;
app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (shutdownPromise !== null) return;
  const analysisShutdown = ignoreCleanupFailure(() => analysisIpcLifecycle?.shutdown() ?? Promise.resolve());
  const exportShutdown = ignoreCleanupFailure(() => exportIpcLifecycle?.shutdown() ?? Promise.resolve());
  shutdownPromise = (async () => {
    await ignoreCleanupFailure(() => cloudAccountRuntimeState.current?.shutdown() ?? Promise.resolve());
    await ignoreCleanupFailure(() => searchIpcLifecycle?.shutdown() ?? Promise.resolve());
    await ignoreCleanupFailure(() => trendingIpcLifecycle?.shutdown() ?? Promise.resolve());
    await analysisShutdown;
    await exportShutdown;
    await ignoreCleanupFailure(() => sessionManager?.closeAll() ?? Promise.resolve());
    try { database.close(); }
    finally {
      shutdownComplete = true;
      app.quit();
    }
  })();
});
}

startSingleInstanceApplication({
  app,
  routeSecondInstance: (argv) => cloudAccountRuntimeState.current?.routeSecondInstance(argv),
  startPrimaryInstance,
});
