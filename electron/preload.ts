import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("radar", {});
