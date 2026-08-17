import { contextBridge, ipcRenderer } from "electron";
import type { RadarApi, SearchProgressEvent, TrendingProgressEvent } from "../src/types/radar-api";

const SEARCH_CHANNELS = {
  start: "radar:search:start",
  resume: "radar:search:resume",
  openRecoveryWindow: "radar:search:open-recovery-window",
  cancel: "radar:search:cancel",
  latestRecovery: "radar:search:latest-recovery",
  listResults: "radar:search:list-results",
  progress: "radar:search:progress",
} as const;

const ACCOUNT_CHANNELS = {
  getStatus: "radar:account:get-status",
  openLogin: "radar:account:open-login",
  clearSession: "radar:account:clear-session",
} as const;

const TRENDING_CHANNELS = {
  discover: "radar:trending:discover",
  cancel: "radar:trending:cancel",
  latest: "radar:trending:latest",
  progress: "radar:trending:progress",
} as const;

const ANALYSIS_CHANNELS = {
  health: "radar:analysis:health",
  models: "radar:analysis:models",
  generate: "radar:analysis:generate",
  cancel: "radar:analysis:cancel",
} as const;

const radarApi: RadarApi = {
  accounts: {
    getStatus: (platform) => ipcRenderer.invoke(ACCOUNT_CHANNELS.getStatus, platform),
    openLogin: (platform) => ipcRenderer.invoke(ACCOUNT_CHANNELS.openLogin, platform),
    clearSession: (platform) => ipcRenderer.invoke(ACCOUNT_CHANNELS.clearSession, platform),
  },
  search: {
    start: (request) => ipcRenderer.invoke(SEARCH_CHANNELS.start, request),
    resume: (jobId) => ipcRenderer.invoke(SEARCH_CHANNELS.resume, jobId),
    openRecoveryWindow: (jobId) => ipcRenderer.invoke(SEARCH_CHANNELS.openRecoveryWindow, jobId),
    cancel: (jobId) => ipcRenderer.invoke(SEARCH_CHANNELS.cancel, jobId),
    getLatestRecovery: () => ipcRenderer.invoke(SEARCH_CHANNELS.latestRecovery),
    listResults: (query) => ipcRenderer.invoke(SEARCH_CHANNELS.listResults, query),
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: SearchProgressEvent) => listener(progress);
      ipcRenderer.on(SEARCH_CHANNELS.progress, handler);
      return () => ipcRenderer.removeListener(SEARCH_CHANNELS.progress, handler);
    },
  },
  trending: {
    discover: (request) => ipcRenderer.invoke(TRENDING_CHANNELS.discover, request),
    cancel: (jobId) => ipcRenderer.invoke(TRENDING_CHANNELS.cancel, jobId),
    latest: (request) => ipcRenderer.invoke(TRENDING_CHANNELS.latest, request),
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: TrendingProgressEvent) => listener(progress);
      ipcRenderer.on(TRENDING_CHANNELS.progress, handler);
      return () => ipcRenderer.removeListener(TRENDING_CHANNELS.progress, handler);
    },
  },
  analysis: {
    health: () => ipcRenderer.invoke(ANALYSIS_CHANNELS.health),
    models: () => ipcRenderer.invoke(ANALYSIS_CHANNELS.models),
    generate: (request) => ipcRenderer.invoke(ANALYSIS_CHANNELS.generate, request),
    cancel: (request) => ipcRenderer.invoke(ANALYSIS_CHANNELS.cancel, request),
  },
};

contextBridge.exposeInMainWorld("radar", radarApi);
