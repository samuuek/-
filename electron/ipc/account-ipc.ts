import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { SessionManager } from "../browser/session-manager";

export const ACCOUNT_CHANNELS = {
  getStatus: "radar:account:get-status",
  openLogin: "radar:account:open-login",
  clearSession: "radar:account:clear-session",
} as const;

const platformSchema = z.enum(["douyin", "xiaohongshu"]);

interface RegisterAccountIpcOptions {
  ipcMain: Pick<IpcMain, "handle">;
  sessionManager: Pick<SessionManager, "getStatus" | "openLogin" | "clearSession">;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
}

export function registerAccountIpc({ ipcMain, sessionManager, isTrustedSender }: RegisterAccountIpcOptions): void {
  const platform = (event: IpcMainInvokeEvent, rawPlatform: unknown) => {
    if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender");
    return platformSchema.parse(rawPlatform);
  };
  ipcMain.handle(ACCOUNT_CHANNELS.getStatus, (event, rawPlatform: unknown) => (
    sessionManager.getStatus(platform(event, rawPlatform))
  ));
  ipcMain.handle(ACCOUNT_CHANNELS.openLogin, (event, rawPlatform: unknown) => (
    sessionManager.openLogin(platform(event, rawPlatform))
  ));
  ipcMain.handle(ACCOUNT_CHANNELS.clearSession, (event, rawPlatform: unknown) => (
    sessionManager.clearSession(platform(event, rawPlatform))
  ));
}
