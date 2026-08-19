import { lstat, mkdtemp, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TempMediaLease } from "./temp-media-lease";
import { AsrSidecarError } from "./asr-sidecar";
import { TranscriptService, type TranscriptSource } from "./transcript-service";

const roots: string[] = [];
const baseVideo: TranscriptSource = {
  taskId: "00000000-0000-4000-8000-000000000010",
  platform: "douyin",
  canonicalUrl: "https://www.douyin.com/video/123",
  title: "标题",
  body: null,
  visibleCaption: null,
  playback: "normal",
};

async function root(): Promise<string> {
  const value = await mkdtemp(path.join(os.tmpdir(), "radar-transcript-test-"));
  roots.push(value);
  return value;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((value) => import("node:fs/promises").then(({ rm }) => rm(value, { recursive: true, force: true }))));
});

describe("TranscriptService", () => {
  it("prefers a visible caption and never acquires media", async () => {
    const createLease = vi.fn();
    const service = new TranscriptService({ allowLocalAudio: true, createLease, mediaProvider: { acquire: vi.fn() }, asr: { transcribe: vi.fn() } });

    await expect(service.acquire({ ...baseVideo, visibleCaption: "  原始字幕内容  ", body: "更长的正文" }, new AbortController().signal)).resolves.toEqual({
      mode: "caption", text: "原始字幕内容", language: null, warnings: [],
    });
    expect(createLease).not.toHaveBeenCalled();
  });

  it("uses visible body text only when it is suitable as script", async () => {
    const service = new TranscriptService({ allowLocalAudio: false });
    await expect(service.acquire({ ...baseVideo, visibleCaption: null, body: "先提出痛点，再展示三步解决办法，最后明确邀请观众收藏并关注。" }, new AbortController().signal)).resolves.toEqual({
      mode: "caption",
      text: "先提出痛点，再展示三步解决办法，最后明确邀请观众收藏并关注。",
      language: null,
      warnings: ["visible-body-used"],
    });
    await expect(service.acquire({ ...baseVideo, body: "#穿搭 #热门" }, new AbortController().signal)).resolves.toMatchObject({ mode: "metadata-only", text: null });
  });

  it("uses temporary normal-playback audio only after explicit opt-in and always disposes it on success", async () => {
    const tempRoot = await root();
    const lease = await TempMediaLease.create(baseVideo.taskId, { root: tempRoot });
    const dispose = vi.spyOn(lease, "dispose");
    const mediaProvider = { acquire: vi.fn(async (_video, destination: string) => { expect(destination).toBe(lease.path); }) };
    const asr = { transcribe: vi.fn(async (input: string) => ({ text: "ASR 原文", language: "zh" })) };
    const service = new TranscriptService({ allowLocalAudio: true, createLease: async () => lease, mediaProvider, asr });

    await expect(service.acquire(baseVideo, new AbortController().signal)).resolves.toEqual({ mode: "asr", text: "ASR 原文", language: "zh", warnings: [] });
    expect(dispose).toHaveBeenCalledOnce();
    await expect(lstat(path.dirname(lease.path))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(tempRoot)).resolves.toEqual([]);
  });

  it.each([false, true])("does not acquire audio unless both opt-in and normal playback are present (opt-in=%s)", async (allowLocalAudio) => {
    const createLease = vi.fn();
    const service = new TranscriptService({ allowLocalAudio, createLease, mediaProvider: { acquire: vi.fn() }, asr: { transcribe: vi.fn() } });
    const video = { ...baseVideo, playback: allowLocalAudio ? "unavailable" as const : "normal" as const };
    await expect(service.acquire(video, new AbortController().signal)).resolves.toMatchObject({ mode: "metadata-only", text: null });
    expect(createLease).not.toHaveBeenCalled();
  });

  it("disposes temporary media when ASR throws and returns metadata-only without claiming a script", async () => {
    const tempRoot = await root();
    const lease = await TempMediaLease.create(baseVideo.taskId, { root: tempRoot });
    const service = new TranscriptService({
      allowLocalAudio: true,
      createLease: async () => lease,
      mediaProvider: { acquire: async () => undefined },
      asr: { transcribe: async () => { throw new Error("ASR failed"); } },
    });

    await expect(service.acquire(baseVideo, new AbortController().signal)).resolves.toEqual({
      mode: "metadata-only", text: null, language: null, warnings: ["local-asr-unavailable", "full-transcript-unavailable"],
    });
    await expect(readdir(tempRoot)).resolves.toEqual([]);
  });

  it("does not delete audio when process-tree exit could not be confirmed", async () => {
    const tempRoot = await root();
    const lease = await TempMediaLease.create(baseVideo.taskId, { root: tempRoot });
    const dispose = vi.spyOn(lease, "dispose");
    const controller = new AbortController();
    const service = new TranscriptService({
      allowLocalAudio: true,
      createLease: async () => lease,
      mediaProvider: { acquire: async () => undefined },
      asr: { transcribe: async () => {
        controller.abort();
        throw new AsrSidecarError("termination-timeout");
      } },
    });

    await expect(service.acquire(baseVideo, controller.signal)).resolves.toEqual({
      mode: "metadata-only",
      text: null,
      language: null,
      warnings: ["local-asr-process-exit-unconfirmed", "full-transcript-unavailable"],
    });
    expect(dispose).not.toHaveBeenCalled();
    await expect(lstat(path.dirname(lease.path))).resolves.toBeDefined();
  });

  it("disposes temporary media and preserves AbortError when media acquisition is cancelled", async () => {
    const tempRoot = await root();
    const lease = await TempMediaLease.create(baseVideo.taskId, { root: tempRoot });
    const controller = new AbortController();
    const service = new TranscriptService({
      allowLocalAudio: true,
      createLease: async () => lease,
      mediaProvider: { acquire: async () => { controller.abort(); throw new DOMException("cancelled", "AbortError"); } },
      asr: { transcribe: vi.fn() },
    });

    await expect(service.acquire(baseVideo, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(readdir(tempRoot)).resolves.toEqual([]);
  });

  it("returns explicit metadata-only warnings when no full text is available", async () => {
    const service = new TranscriptService({ allowLocalAudio: false });
    await expect(service.acquire({ ...baseVideo, playback: "unavailable" }, new AbortController().signal)).resolves.toEqual({
      mode: "metadata-only", text: null, language: null, warnings: ["local-audio-not-enabled", "full-transcript-unavailable"],
    });
  });
});
