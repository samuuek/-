import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";

import type { CloudAccountSnapshot } from "../cloud/cloud-account-service";
import { CLOUD_ACCOUNT_CHANNELS, registerCloudAccountIpc } from "./cloud-account-ipc";

const profile = {
  id: "user_Account1",
  displayName: "灵感用户",
  maskedEmail: "u***@example.com",
  plan: "free" as const,
  capabilities: ["cloudAccountV1"] as ["cloudAccountV1"],
  updatedAt: "2026-08-18T08:00:00.000Z",
};

const authenticatedSnapshot: CloudAccountSnapshot = {
  status: "authenticated",
  profile,
  persistence: "encrypted",
  error: null,
};

function harness(trusted = true) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const send = vi.fn();
  let destroyed = false;
  const trustedUrl = "file:///app/index.html";
  let currentFrame: { url: string } = { url: trustedUrl };
  const sender = { send, isDestroyed: () => destroyed };
  const senderIdentity: unknown = sender;
  let progressListener: ((snapshot: CloudAccountSnapshot) => void) | null = null;
  const service = {
    snapshot: vi.fn(() => authenticatedSnapshot),
    startLogin: vi.fn(async () => ({ status: "browser-opened" as const })),
    cancelLogin: vi.fn(async () => authenticatedSnapshot),
    refresh: vi.fn(async () => authenticatedSnapshot),
    logout: vi.fn(async () => ({ ...authenticatedSnapshot, status: "signed-out" as const, profile: null })),
    subscribe: vi.fn((listener: (snapshot: CloudAccountSnapshot) => void) => {
      progressListener = listener;
      return () => { progressListener = null; };
    }),
  };
  const isTrustedSender = vi.fn((event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">) => (
    trusted
    && event.sender === senderIdentity
    && event.senderFrame === currentFrame
    && event.senderFrame?.url === trustedUrl
  ));
  registerCloudAccountIpc({
    ipcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      }),
    } as never,
    service,
    isTrustedSender,
  });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender, senderFrame: currentFrame }, ...args);
  return {
    invoke,
    service,
    send,
    isTrustedSender,
    destroySender: () => { destroyed = true; },
    destroyFrame: () => {
      Object.defineProperty(currentFrame, "url", {
        configurable: true,
        get: () => { throw new Error("frame was destroyed"); },
      });
    },
    navigateSender: (url: string) => { currentFrame.url = url; },
    replaceMainFrame: () => { currentFrame = { url: trustedUrl }; },
    progress: (snapshot: CloudAccountSnapshot) => progressListener?.(snapshot),
  };
}

describe("cloud account IPC", () => {
  it("registers only zero-argument cloud account commands and forwards their sanitized results", async () => {
    const { invoke, service } = harness();

    const snapshot = invoke(CLOUD_ACCOUNT_CHANNELS.snapshot) as CloudAccountSnapshot;
    const start = await invoke(CLOUD_ACCOUNT_CHANNELS.startLogin);
    await invoke(CLOUD_ACCOUNT_CHANNELS.cancelLogin);
    await invoke(CLOUD_ACCOUNT_CHANNELS.refresh);
    const signedOut = await invoke(CLOUD_ACCOUNT_CHANNELS.logout) as CloudAccountSnapshot;

    expect(service.snapshot).toHaveBeenCalledOnce();
    expect(service.startLogin).toHaveBeenCalledOnce();
    expect(service.cancelLogin).toHaveBeenCalledOnce();
    expect(service.refresh).toHaveBeenCalledOnce();
    expect(service.logout).toHaveBeenCalledOnce();
    expect(start).toEqual({ status: "browser-opened" });
    expect(snapshot).toEqual(authenticatedSnapshot);
    expect(snapshot).not.toBe(authenticatedSnapshot);
    expect(snapshot.profile).not.toBe(profile);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.profile)).toBe(true);
    expect(Object.isFrozen(snapshot.profile?.capabilities)).toBe(true);
    expect(signedOut).toEqual({ ...authenticatedSnapshot, status: "signed-out", profile: null });
  });

  it("checks sender trust before rejecting extra arguments on every invoke", async () => {
    const untrusted = harness(false);
    for (const channel of Object.values(CLOUD_ACCOUNT_CHANNELS).filter((channel) => channel !== CLOUD_ACCOUNT_CHANNELS.progress)) {
      await expect(Promise.resolve().then(() => untrusted.invoke(channel, "extra"))).rejects.toThrow("Unauthorized IPC sender");
    }
    expect(untrusted.service.snapshot).not.toHaveBeenCalled();
    expect(untrusted.service.startLogin).not.toHaveBeenCalled();

    const trusted = harness();
    for (const channel of Object.values(CLOUD_ACCOUNT_CHANNELS).filter((channel) => channel !== CLOUD_ACCOUNT_CHANNELS.progress)) {
      await expect(Promise.resolve().then(() => trusted.invoke(channel, "extra"))).rejects.toThrow("Unexpected IPC payload");
    }
    expect(trusted.service.snapshot).not.toHaveBeenCalled();
    expect(trusted.service.startLogin).not.toHaveBeenCalled();
    expect(trusted.service.cancelLogin).not.toHaveBeenCalled();
    expect(trusted.service.refresh).not.toHaveBeenCalled();
    expect(trusted.service.logout).not.toHaveBeenCalled();
  });

  it("allowlists public fields instead of forwarding secrets or raw objects", async () => {
    const { invoke, service } = harness();
    const unsafe = {
      ...authenticatedSnapshot,
      accessToken: "ACCESS_SECRET",
      callbackUrl: "video-inspiration-radar://oauth/callback?code=SECRET",
      profile: { ...profile, rawClerkObject: { privateMetadata: "SECRET" } },
    } as unknown as CloudAccountSnapshot;
    service.snapshot.mockReturnValueOnce(unsafe);
    service.startLogin.mockResolvedValueOnce({ status: "browser-opened", authorizationUrl: "https://accounts.example/SECRET" } as never);

    const snapshot = invoke(CLOUD_ACCOUNT_CHANNELS.snapshot);
    const start = await invoke(CLOUD_ACCOUNT_CHANNELS.startLogin);

    expect(snapshot).toEqual(authenticatedSnapshot);
    expect(JSON.stringify(snapshot)).not.toContain("SECRET");
    expect(start).toEqual({ status: "browser-opened" });
    expect(JSON.stringify(start)).not.toContain("SECRET");
  });

  it("sends cloned progress only to a live trusted sender and contains send failures", () => {
    const active = harness();
    active.invoke(CLOUD_ACCOUNT_CHANNELS.snapshot);
    active.progress(authenticatedSnapshot);

    expect(active.send).toHaveBeenCalledOnce();
    const sent = active.send.mock.calls[0][1] as CloudAccountSnapshot;
    expect(active.send).toHaveBeenCalledWith(CLOUD_ACCOUNT_CHANNELS.progress, sent);
    expect(sent).toEqual(authenticatedSnapshot);
    expect(sent).not.toBe(authenticatedSnapshot);
    expect(Object.isFrozen(sent)).toBe(true);

    active.destroySender();
    active.progress(authenticatedSnapshot);
    expect(active.send).toHaveBeenCalledOnce();

    const closing = harness();
    closing.invoke(CLOUD_ACCOUNT_CHANNELS.snapshot);
    closing.send.mockImplementationOnce(() => { throw new Error("sender destroyed during send"); });
    expect(() => closing.progress(authenticatedSnapshot)).not.toThrow();
    expect(closing.service.snapshot()).toBe(authenticatedSnapshot);
  });

  it("revalidates the same current trusted main frame immediately before every progress send", () => {
    const subject = harness();
    subject.invoke(CLOUD_ACCOUNT_CHANNELS.snapshot);
    subject.progress(authenticatedSnapshot);
    expect(subject.send).toHaveBeenCalledOnce();

    subject.navigateSender("https://attacker.example/");
    subject.progress(authenticatedSnapshot);
    expect(subject.send).toHaveBeenCalledOnce();

    subject.replaceMainFrame();
    subject.progress(authenticatedSnapshot);
    expect(subject.send).toHaveBeenCalledOnce();

    subject.invoke(CLOUD_ACCOUNT_CHANNELS.snapshot);
    subject.progress(authenticatedSnapshot);
    expect(subject.send).toHaveBeenCalledTimes(2);

    subject.destroyFrame();
    expect(() => subject.progress(authenticatedSnapshot)).not.toThrow();
    expect(subject.send).toHaveBeenCalledTimes(2);
    expect(subject.service.snapshot()).toBe(authenticatedSnapshot);
  });
});
