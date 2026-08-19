import { randomUUID } from "node:crypto";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { z } from "zod";

import type { TrendingRepository } from "../db/trending-repository";
import type { TrendingRequest } from "../../src/domain/trending";
import { parseTrendingRequest, type TrendingProgress, type TrendingService, type TrendingSnapshot } from "../../src/services/trending-service";

export const TRENDING_CHANNELS = {
  discover: "radar:trending:discover",
  cancel: "radar:trending:cancel",
  latest: "radar:trending:latest",
  progress: "radar:trending:progress",
} as const;

const jobIdSchema = z.string().uuid();

export function parseTrendingCancelRequest(value: unknown): string {
  return jobIdSchema.parse(value);
}

interface RegisterTrendingIpcOptions {
  ipcMain: Pick<IpcMain, "handle">;
  service: Pick<TrendingService, "discover">;
  repository: Pick<TrendingRepository, "getLatest">;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
}

export interface TrendingIpcLifecycle {
  shutdown(): Promise<void>;
  waitForIdle(): Promise<void>;
}

export function registerTrendingIpc({ ipcMain, service, repository, isTrustedSender }: RegisterTrendingIpcOptions): TrendingIpcLifecycle {
  let active: { jobId: string; request: TrendingRequest; controller: AbortController; completion: Promise<void> } | null = null;
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;
  const assertTrusted = (event: IpcMainInvokeEvent) => {
    if (!isTrustedSender(event)) throw new Error("Unauthorized IPC sender");
  };
  const notify = (event: IpcMainInvokeEvent, payload: unknown) => {
    if (typeof event.sender.isDestroyed === "function" && event.sender.isDestroyed()) return;
    try { event.sender.send(TRENDING_CHANNELS.progress, payload); } catch { /* renderer may close while work is persisted */ }
  };

  const run = (event: IpcMainInvokeEvent, jobId: string, request: TrendingRequest, controller: AbortController): Promise<void> => {
    let latestProgress: TrendingProgress = { platform: null, phase: "discovering", collected: 0 };
    return service.discover(request, controller.signal, (progress) => {
      latestProgress = progress;
      notify(event, { jobId, request, progress, snapshot: null });
    }).then((snapshot: TrendingSnapshot) => {
      notify(event, {
        jobId,
        request,
        progress: { platform: snapshot.pausedPlatform, phase: snapshot.status === "completed" ? "completed" : snapshot.status, collected: snapshot.candidateInputs.length },
        snapshot,
      });
    }).catch(() => {
      notify(event, { jobId, request, progress: latestProgress, snapshot: null, error: "discovery-failed" });
    }).finally(() => {
      if (active?.jobId === jobId) active = null;
    });
  };

  ipcMain.handle(TRENDING_CHANNELS.discover, (event, rawRequest: unknown) => {
    assertTrusted(event);
    const request = parseTrendingRequest(rawRequest);
    if (shuttingDown) return { status: "shutting-down" as const };
    if (active !== null) return { status: "busy" as const, activeJobId: active.jobId, request: active.request };
    const jobId = randomUUID();
    const controller = new AbortController();
    const next = { jobId, request, controller, completion: Promise.resolve() };
    active = next;
    next.completion = run(event, jobId, request, controller);
    return { status: "started" as const, jobId, request };
  });

  ipcMain.handle(TRENDING_CHANNELS.cancel, (event, rawJobId: unknown) => {
    assertTrusted(event);
    const jobId = parseTrendingCancelRequest(rawJobId);
    if (active?.jobId !== jobId) return { cancelled: false };
    active.controller.abort();
    return { cancelled: true };
  });

  ipcMain.handle(TRENDING_CHANNELS.latest, (event, rawRequest: unknown) => {
    assertTrusted(event);
    const request = parseTrendingRequest(rawRequest);
    return repository.getLatest(request);
  });

  return {
    waitForIdle: () => active?.completion ?? Promise.resolve(),
    shutdown: () => {
      if (shutdownPromise !== null) return shutdownPromise;
      shuttingDown = true;
      const running = active;
      running?.controller.abort();
      shutdownPromise = running?.completion ?? Promise.resolve();
      return shutdownPromise;
    },
  };
}
