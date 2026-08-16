import { contextBridge, ipcRenderer } from "electron";
import type { RadarApi, SearchProgressEvent } from "../src/types/radar-api";

const SEARCH_CHANNELS = {
  start: "radar:search:start",
  cancel: "radar:search:cancel",
  listResults: "radar:search:list-results",
  progress: "radar:search:progress",
} as const;

const radarApi: RadarApi = {
  search: {
    start: (request) => ipcRenderer.invoke(SEARCH_CHANNELS.start, request),
    cancel: (jobId) => ipcRenderer.invoke(SEARCH_CHANNELS.cancel, jobId),
    listResults: (query) => ipcRenderer.invoke(SEARCH_CHANNELS.listResults, query),
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: SearchProgressEvent) => listener(progress);
      ipcRenderer.on(SEARCH_CHANNELS.progress, handler);
      return () => ipcRenderer.removeListener(SEARCH_CHANNELS.progress, handler);
    },
  },
};

contextBridge.exposeInMainWorld("radar", radarApi);
