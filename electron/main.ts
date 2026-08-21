import { app, BrowserWindow, dialog, ipcMain, safeStorage } from "electron";
import { access } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openDatabase } from "./db/database";
import { VideoRepository } from "./db/video-repository";
import { registerSearchIpc } from "./ipc/search-ipc";
import { MockConnector } from "../src/connectors/mock-connector";
import type { PlatformConnector } from "../src/connectors/platform-connector";
import { SearchService } from "../src/services/search-service";
import { configureWindowSecurity, isTrustedApplicationFrame } from "./security/window-security";
import { CredentialStore } from "./security/credential-store";
import { SessionManager, launchPlaywrightPersistentContext } from "./browser/session-manager";
import { registerAccountIpc } from "./ipc/account-ipc";
import { CLOUD_ACCOUNT_CHANNELS, registerCloudAccountIpc } from "./ipc/cloud-account-ipc";
import {
  BrowserPolicy,
  isRetryablePlaywrightNavigationError,
} from "./browser/browser-policy";
import { DouyinConnector } from "../src/connectors/douyin/douyin-connector";
import { XiaohongshuConnector } from "../src/connectors/xiaohongshu/xiaohongshu-connector";
import {
  createApplicationShutdown,
  createApplicationStartupLifecycle,
  createWindowCloseHandler,
  initializeCloudAccountApplication,
} from "./main-runtime";
import { initializePlatformRuntime } from "./mock-platform-runtime";
import { createCloudAccountRuntime, type CloudAccountRuntime } from "./cloud/cloud-account-runtime";
import { MockCloudAccountService } from "./cloud/mock-cloud-account-service";
import type { SearchIpcLifecycle } from "./ipc/search-ipc";
import { TrendingRepository } from "./db/trending-repository";
import { registerTrendingIpc, type TrendingIpcLifecycle } from "./ipc/trending-ipc";
import type { TrendingConnector } from "../src/connectors/trending-connector";
import { DouyinTrendingConnector } from "../src/connectors/douyin/douyin-trending";
import { XiaohongshuTrendingConnector } from "../src/connectors/xiaohongshu/xiaohongshu-trending";
import { TrendingService } from "../src/services/trending-service";
import { ModelRuntime } from "./ai/model-runtime";
import { registerAnalysisIpc, type AnalysisIpcLifecycle } from "./ipc/analysis-ipc";
import { createMockRecords } from "./mock-records";
import { AnalysisService } from "../src/services/analysis-service";
import { TranscriptSourceResolverImpl } from "./ai/transcript-source-resolver";
import { createMockTranscriptSourceResolver } from "./ai/mock-transcript-source-resolver";
import { MockAnalysisRuntime } from "./ai/mock-analysis-runtime";
import { TempMediaLease } from "./ai/temp-media-lease";
import { shouldUseDeterministicMockRuntime } from "./runtime-mode";
import { createWindowsExactChildTreeTerminator } from "./ai/windows-process-tree-terminator";
import { createLocalAsrRuntime } from "./ai/local-asr-runtime";
import { ExportRepository } from "./db/export-repository";
import { ExportService } from "./export/export-service";
import { createExportInputLoader } from "./export/export-data-source";
import { registerExportIpc, type ExportIpcLifecycle } from "./ipc/export-ipc";
import { applicationLogger } from "./logging/redacting-logger";
import {
  createRendererWindowLifecycle,
  RENDERER_READY_CHANNEL,
  type RendererWindowLifecycle,
} from "./renderer-window";

const useMockConnectors = shouldUseDeterministicMockRuntime({
  isPackaged: app.isPackaged,
  args: process.argv,
  e2eDataDirectory: process.env.RADAR_E2E_DATA_DIR,
  packagedE2e: process.env.RADAR_PACKAGED_E2E === "1",
});
const mockReferenceTime = Date.now();
type RuntimeSessionManager = Pick<
  SessionManager,
  "getStatus" | "openLogin" | "clearSession" | "getContext"
  | "retainRecoveryPage" | "claimRecoveryPage" | "focusRecoveryPage" | "closeAll"
>;

const applicationUserDataDirectory = useMockConnectors && process.env.RADAR_E2E_DATA_DIR
  ? process.env.RADAR_E2E_DATA_DIR
  : path.join(app.getPath("appData"), "video-inspiration-radar");
app.setPath("userData", applicationUserDataDirectory);

const database = openDatabase(path.join(app.getPath("userData"), "video-inspiration-radar.sqlite"));
const repository = new VideoRepository(database);
const trendingRepository = new TrendingRepository(database);
const exportRepository = new ExportRepository(database);
const rendererFilePath = path.join(__dirname, "..", "renderer", "index.html");
const rendererUrl = app.isPackaged || useMockConnectors
  ? pathToFileURL(rendererFilePath).toString()
  : "http://localhost:5173/";
let applicationWindow: BrowserWindow | null = null;
let searchIpcLifecycle: SearchIpcLifecycle | null = null;
let trendingIpcLifecycle: TrendingIpcLifecycle | null = null;
let analysisIpcLifecycle: AnalysisIpcLifecycle | null = null;
let exportIpcLifecycle: ExportIpcLifecycle | null = null;
let runtimeSessionManager: RuntimeSessionManager | null = null;
let cloudAccountRuntime: CloudAccountRuntime | null = null;
let stopCloudAccountIpc = (): void => undefined;
const startupLifecycle = createApplicationStartupLifecycle();

app.on("second-instance", (_event, argv) => {
  cloudAccountRuntime?.routeSecondInstance(argv);
});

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
      preload: path.join(__dirname, "preload.js")
    }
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
  configureWindowSecurity(window, rendererUrl, useMockConnectors ? async () => undefined : undefined);

  rendererLifecycle = createRendererWindowLifecycle({
    window,
    load: () => app.isPackaged || useMockConnectors
      ? window.loadFile(rendererFilePath)
      : window.loadURL("http://localhost:5173"),
  });
}

void initializeCloudAccountApplication({
  lifecycle: startupLifecycle,
  whenReady: () => app.whenReady(),
  createService: () => new MockCloudAccountService({
    stateFilePath: path.join(app.getPath("userData"), "cloud-account-e2e-state.json"),
  }),
  createRuntime: (service) => {
    const runtime = createCloudAccountRuntime({
      service,
      focusWindow: () => {
        if (applicationWindow === null) return;
        if (applicationWindow.isMinimized()) applicationWindow.restore();
        applicationWindow.focus();
      },
    });
    cloudAccountRuntime = runtime;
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
      new MockConnector("douyin", createMockRecords("douyin", 12, mockReferenceTime), "authenticated", 100, {
        pauseOnceWhenQueryIncludes: "恢复验证",
        pauseAfterRecords: 2,
      }),
      new MockConnector("xiaohongshu", createMockRecords("xiaohongshu", 12, mockReferenceTime), "authenticated", 100),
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
          for (const record of createMockRecords(platform, 12, mockReferenceTime)) {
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
  const trendingService = new TrendingService(
    trendingConnectors,
    trendingRepository,
    repository,
    useMockConnectors ? () => new Date(mockReferenceTime) : undefined,
  );
  trendingIpcLifecycle = registerTrendingIpc({
    ipcMain,
    service: trendingService,
    repository: trendingRepository,
    isTrustedSender: (event) => isTrustedApplicationFrame(event, applicationWindow, rendererUrl),
  });
  const modelRuntime = useMockConnectors ? new MockAnalysisRuntime() : new ModelRuntime({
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
  const localAsrRuntime = !useMockConnectors && systemRoot !== undefined
    ? await createLocalAsrRuntime({
        userDataDirectory: app.getPath("userData"),
        processTreeTerminator: createWindowsExactChildTreeTerminator({ systemRoot }),
        logger: applicationLogger,
      })
    : null;
  if (signal.aborted) return;
  const analysisService = new AnalysisService({
    repository,
    modelRuntime,
    modelIdentifier: modelRuntime.configuration().selectedModel,
    transcriptSourceResolver: useMockConnectors
      ? createMockTranscriptSourceResolver()
      : new TranscriptSourceResolverImpl({ sessionManager: runtime.sessionManager, localAsr: localAsrRuntime?.asr }),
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
      if (useMockConnectors && process.env.RADAR_E2E_DATA_DIR !== undefined) {
        return { canceled: false, filePath: path.join(process.env.RADAR_E2E_DATA_DIR, defaultFilename) };
      }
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
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

const handleAllWindowsClosed = createWindowCloseHandler({
  platform: process.platform,
  waitForSearchIdle: () => searchIpcLifecycle?.waitForIdle() ?? Promise.resolve(),
  waitForTrendingIdle: () => trendingIpcLifecycle?.waitForIdle() ?? Promise.resolve(),
  shutdownAnalysis: () => analysisIpcLifecycle?.shutdown() ?? Promise.resolve(),
  waitForExportIdle: () => exportIpcLifecycle?.waitForIdle() ?? Promise.resolve(),
  hasOpenWindows: () => BrowserWindow.getAllWindows().length > 0,
  quit: () => app.quit(),
});

app.on("window-all-closed", () => {
  void handleAllWindowsClosed();
});

const shutdownApplication = createApplicationShutdown({
  shutdownStartup: () => startupLifecycle.shutdown(),
  stopCloudIpc: () => stopCloudAccountIpc(),
  shutdownCloud: () => cloudAccountRuntime?.shutdown() ?? Promise.resolve(),
  shutdownSearch: () => searchIpcLifecycle?.shutdown() ?? Promise.resolve(),
  shutdownTrending: () => trendingIpcLifecycle?.shutdown() ?? Promise.resolve(),
  shutdownAnalysis: () => analysisIpcLifecycle?.shutdown() ?? Promise.resolve(),
  shutdownExport: () => exportIpcLifecycle?.shutdown() ?? Promise.resolve(),
  closeSessions: () => runtimeSessionManager?.closeAll() ?? Promise.resolve(),
  closeDatabase: () => database.close(),
  quit: () => app.quit(),
});

app.on("before-quit", (event) => {
  void shutdownApplication(event);
});
