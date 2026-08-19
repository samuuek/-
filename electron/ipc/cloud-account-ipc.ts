import type { IpcMain, IpcMainInvokeEvent } from "electron";

import type { CloudAccountProfile } from "../cloud/cloud-account-contract";
import type { CloudAccountService, CloudAccountSnapshot } from "../cloud/cloud-account-service";

export const CLOUD_ACCOUNT_CHANNELS = {
  snapshot: "radar:cloud-account:snapshot",
  startLogin: "radar:cloud-account:start-login",
  cancelLogin: "radar:cloud-account:cancel-login",
  refresh: "radar:cloud-account:refresh",
  logout: "radar:cloud-account:logout",
  progress: "radar:cloud-account:progress",
} as const;

type CloudAccountStartResult = Awaited<ReturnType<CloudAccountService["startLogin"]>>;
type CloudAccountIpcService = Pick<
  CloudAccountService,
  "snapshot" | "startLogin" | "cancelLogin" | "refresh" | "logout" | "subscribe"
>;

interface CloudAccountIpcOptions {
  ipcMain: Pick<IpcMain, "handle">;
  service: CloudAccountIpcService;
  isTrustedSender(event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">): boolean;
}

function sanitizedProfile(profile: CloudAccountProfile): CloudAccountProfile {
  const capabilities: ["cloudAccountV1"] = [profile.capabilities[0]];
  Object.freeze(capabilities);
  return Object.freeze({
    id: profile.id,
    displayName: profile.displayName,
    maskedEmail: profile.maskedEmail,
    plan: profile.plan,
    capabilities,
    updatedAt: profile.updatedAt,
  });
}

function sanitizedSnapshot(snapshot: CloudAccountSnapshot): CloudAccountSnapshot {
  return Object.freeze({
    status: snapshot.status,
    profile: snapshot.profile === null ? null : sanitizedProfile(snapshot.profile),
    persistence: snapshot.persistence,
    error: snapshot.error,
  });
}

function sanitizedStartResult(result: CloudAccountStartResult): CloudAccountStartResult {
  return Object.freeze({ status: result.status });
}

function sanitizedFailure(): Error {
  return new Error("Cloud account operation failed");
}

export function registerCloudAccountIpc({
  ipcMain,
  service,
  isTrustedSender,
}: CloudAccountIpcOptions): () => void {
  let recipient: Pick<IpcMainInvokeEvent, "sender" | "senderFrame"> | null = null;

  const prepareInvoke = (event: IpcMainInvokeEvent, values: unknown[]): void => {
    if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender");
    if (values.length !== 0) throw new Error("Unexpected IPC payload");
    recipient = { sender: event.sender, senderFrame: event.senderFrame };
  };

  const snapshotOperation = async (operation: () => Promise<CloudAccountSnapshot>): Promise<CloudAccountSnapshot> => {
    try {
      return sanitizedSnapshot(await operation());
    } catch {
      throw sanitizedFailure();
    }
  };

  ipcMain.handle(CLOUD_ACCOUNT_CHANNELS.snapshot, (event, ...values: unknown[]) => {
    prepareInvoke(event, values);
    try {
      return sanitizedSnapshot(service.snapshot());
    } catch {
      throw sanitizedFailure();
    }
  });
  ipcMain.handle(CLOUD_ACCOUNT_CHANNELS.startLogin, async (event, ...values: unknown[]) => {
    prepareInvoke(event, values);
    try {
      return sanitizedStartResult(await service.startLogin());
    } catch {
      throw sanitizedFailure();
    }
  });
  ipcMain.handle(CLOUD_ACCOUNT_CHANNELS.cancelLogin, (event, ...values: unknown[]) => {
    prepareInvoke(event, values);
    return snapshotOperation(() => service.cancelLogin());
  });
  ipcMain.handle(CLOUD_ACCOUNT_CHANNELS.refresh, (event, ...values: unknown[]) => {
    prepareInvoke(event, values);
    return snapshotOperation(() => service.refresh());
  });
  ipcMain.handle(CLOUD_ACCOUNT_CHANNELS.logout, (event, ...values: unknown[]) => {
    prepareInvoke(event, values);
    return snapshotOperation(() => service.logout());
  });

  return service.subscribe((snapshot) => {
    const target = recipient;
    if (target === null) return;
    try {
      if (target.sender.isDestroyed() || !isTrustedSender(target)) return;
      target.sender.send(CLOUD_ACCOUNT_CHANNELS.progress, sanitizedSnapshot(snapshot));
    } catch {
      // The sender or frame can disappear between validation and send.
    }
  });
}
