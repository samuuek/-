import { contextBridge, ipcRenderer } from "electron";
import type { AnalysisProgressEvent, RadarApi, SearchProgressEvent, TrendingProgressEvent } from "../src/types/radar-api";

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
  start: "radar:analysis:start",
  cancel: "radar:analysis:cancel",
  retry: "radar:analysis:retry",
  status: "radar:analysis:status",
  history: "radar:analysis:history",
  progress: "radar:analysis:progress",
} as const;

const EXPORT_CHANNELS = {
  preview: "radar:export:preview",
  save: "radar:export:save",
  history: "radar:export:history",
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
    start: (request) => ipcRenderer.invoke(ANALYSIS_CHANNELS.start, request),
    cancel: (taskId) => ipcRenderer.invoke(ANALYSIS_CHANNELS.cancel, taskId),
    retry: (analysisId) => ipcRenderer.invoke(ANALYSIS_CHANNELS.retry, analysisId),
    status: () => ipcRenderer.invoke(ANALYSIS_CHANNELS.status),
    history: (videoKey) => ipcRenderer.invoke(ANALYSIS_CHANNELS.history, videoKey),
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: AnalysisProgressEvent) => listener(progress);
      ipcRenderer.on(ANALYSIS_CHANNELS.progress, handler);
      return () => ipcRenderer.removeListener(ANALYSIS_CHANNELS.progress, handler);
    },
  },
  export: {
    preview: (request) => ipcRenderer.invoke(EXPORT_CHANNELS.preview, request),
    save: (request) => ipcRenderer.invoke(EXPORT_CHANNELS.save, request),
    listHistory: () => ipcRenderer.invoke(EXPORT_CHANNELS.history),
  },
};

contextBridge.exposeInMainWorld("radar", radarApi);
