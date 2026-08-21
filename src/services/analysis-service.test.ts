import { describe, expect, it, vi } from "vitest";
import type { ModelGenerationRequest } from "../../electron/ai/model-runtime";
import { TranscriptService, type TranscriptResult, type TranscriptSource } from "../../electron/ai/transcript-service";

import { videoAnalysisSchema } from "../domain/analysis";
import type { VideoRecord } from "../domain/video";
import {
  AnalysisGenerationError,
  AnalysisService,
  VideoNotFoundError,
} from "./analysis-service";

const video: VideoRecord = {
  platform: "douyin",
  platformVideoId: "video-001",
  canonicalUrl: "https://www.douyin.com/video/video-001",
  authorPlatformId: "author-001",
  authorName: "作者",
  authorUrl: "https://www.douyin.com/user/author-001",
  title: "三步做好工作汇报",
  body: "正文",
  contentType: "video",
  hashtags: ["工作汇报"],
  publishedAt: "2026-08-01T00:00:00Z",
  followers: 4_000,
  likes: 12_000,
  comments: 200,
  collections: 100,
  shares: 50,
  capturedAt: "2026-08-16T00:00:00Z",
};

const aiPayload = {
  summary: "用三步框架解决工作汇报问题",
  audience: ["职场新人"],
  contentType: "教程",
  hook: "汇报总被打回？",
  structure: [{ section: "开头", purpose: "提出痛点", evidence: "汇报总被打回" }],
  emotions: ["焦虑", "获得感"],
  painPoints: ["汇报缺少结构"],
  benefits: ["可直接套用"],
  callToAction: "收藏",
  script: "汇报总被打回？先说结论。",
  viralFactors: ["明确痛点", "低门槛步骤"],
  reusableFormula: "痛点 + 三步方法 + 行动号召",
};

function harness(options?: {
  transcript?: { mode: "caption" | "asr" | "metadata-only"; text: string | null; language: string | null; warnings: string[] };
  responses?: string[];
  found?: VideoRecord | null;
  afterTranscript?: () => void;
  afterResolver?: () => void;
  afterGenerate?: () => void;
  noResolver?: boolean;
  resolution?: {
    visibleCaption: string | null;
    body: string | null;
    playback: "normal" | "unavailable";
    localAudioOptIn: boolean;
  };
  transcriptService?: { acquire(source: TranscriptSource, signal: AbortSignal): Promise<TranscriptResult> };
  contextTranscriptService?: { acquire(source: TranscriptSource, signal: AbortSignal): Promise<TranscriptResult> };
  dispose?: () => Promise<void>;
  sourceDisposeTimeoutMs?: number;
}) {
  const transcript = options?.transcript ?? { mode: "caption" as const, text: "汇报总被打回？先说结论。", language: "zh", warnings: [] };
  const responses = [...(options?.responses ?? [JSON.stringify(aiPayload)])];
  const repository = {
    findVideoByStableKey: vi.fn(() => options?.found === undefined ? video : options.found),
    saveAnalysis: vi.fn((input) => ({ ...input })),
  };
  const fakeTranscriptService = {
    acquire: vi.fn(async () => {
      options?.afterTranscript?.();
      return transcript;
    }),
  };
  const transcriptService = options?.transcriptService ?? fakeTranscriptService;
  const transcriptSourceResolver = options?.noResolver ? undefined : {
    resolve: vi.fn(async () => {
      options?.afterResolver?.();
      return {
        ...(options?.resolution ?? {
        visibleCaption: "汇报总被打回？先说结论。",
        body: video.body,
        playback: "normal" as const,
        localAudioOptIn: false,
        }),
        transcriptService: options?.contextTranscriptService ?? transcriptService,
        ...(options?.dispose === undefined ? {} : { dispose: options.dispose }),
      };
    }),
  };
  const modelRuntime = {
    generate: vi.fn(async (_request: ModelGenerationRequest, _signal?: AbortSignal) => {
      options?.afterGenerate?.();
      return { model: "qwen2.5:3b-q4", response: responses.shift() ?? "" };
    }),
  };
  let sequence = 0;
  const service = new AnalysisService({
    repository,
    transcriptSourceResolver,
    modelRuntime,
    modelIdentifier: "qwen2.5:3b",
    createId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
    now: () => new Date("2026-08-17T08:00:00.000Z"),
    sourceDisposeTimeoutMs: options?.sourceDisposeTimeoutMs,
  });
  return { service, repository, transcriptService, fakeTranscriptService, transcriptSourceResolver, modelRuntime };
}

describe("videoAnalysisSchema", () => {
  const complete = {
    completeness: "full",
    sourceText: { mode: "caption", text: "原字幕" },
    ...aiPayload,
    warnings: [],
  };

  it("rejects missing completeness and prose in place of string arrays", () => {
    const { completeness: _omitted, ...missingCompleteness } = complete;
    expect(videoAnalysisSchema.safeParse(missingCompleteness).success).toBe(false);
    expect(videoAnalysisSchema.safeParse({ ...complete, audience: "职场新人" }).success).toBe(false);
  });

  it("rejects script claims and non-basic completeness for metadata-only evidence", () => {
    expect(videoAnalysisSchema.safeParse({
      ...complete,
      completeness: "basic",
      sourceText: { mode: "metadata-only", text: null },
      script: "模型猜测的原稿",
      warnings: ["full-transcript-unavailable"],
    }).success).toBe(false);
    expect(videoAnalysisSchema.safeParse({
      ...complete,
      sourceText: { mode: "metadata-only", text: null },
      script: null,
      warnings: ["full-transcript-unavailable"],
    }).success).toBe(false);
  });
});

describe("AnalysisService task identity", () => {
  it("uses the workflow task id for transcript and model boundaries", async () => {
    const { service, fakeTranscriptService, modelRuntime } = harness();
    const taskId = "00000000-0000-4000-8000-000000000099";
    await service.analyze("douyin:video-001", new AbortController().signal, undefined, taskId);
    expect(fakeTranscriptService.acquire).toHaveBeenCalledWith(expect.objectContaining({ taskId }), expect.any(AbortSignal));
    expect(modelRuntime.generate).toHaveBeenCalledWith(expect.objectContaining({ taskId }), expect.any(AbortSignal));
  });

  it("requests strict structured output with non-null arrays and required strings", async () => {
    const { service, modelRuntime } = harness();
    await service.analyze("douyin:video-001", new AbortController().signal);

    const request = modelRuntime.generate.mock.calls[0]?.[0] as unknown as {
      format?: {
        additionalProperties?: boolean;
        required?: string[];
        properties?: Record<string, { type?: unknown; minLength?: number }>;
      };
    };
    expect(request.format).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining(["emotions", "painPoints", "reusableFormula"]),
      properties: {
        emotions: { type: "array" },
        painPoints: { type: "array" },
        reusableFormula: { type: "string", minLength: 1 },
      },
    });
  });
});

describe("AnalysisService", () => {
  it("keeps recognized source text separate and persists only a validated full analysis", async () => {
    const { service, repository, fakeTranscriptService, modelRuntime } = harness();

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toEqual({
      completeness: "full",
      sourceText: { mode: "caption", text: "汇报总被打回？先说结论。" },
      ...aiPayload,
      warnings: [],
    });
    expect(repository.saveAnalysis).toHaveBeenCalledWith({
      id: "00000000-0000-4000-8000-000000000002",
      videoKey: "douyin:video-001",
      schemaVersion: 1,
      completeness: "full",
      sourceMode: "caption",
      analysis: expect.objectContaining({ sourceText: { mode: "caption", text: "汇报总被打回？先说结论。" } }),
      modelIdentifier: "qwen2.5:3b-q4",
      createdAt: "2026-08-17T08:00:00.000Z",
      updatedAt: "2026-08-17T08:00:00.000Z",
    });
    const prompt = modelRuntime.generate.mock.calls[0]?.[0].prompt as string;
    expect(prompt).toContain("不得重构、补写或声称任何没有字幕或 ASR 证据的原始脚本");
    expect(prompt).toContain("汇报总被打回？先说结论。");
    expect(fakeTranscriptService.acquire).toHaveBeenCalledWith(expect.objectContaining({
      visibleCaption: "汇报总被打回？先说结论。",
      playback: "unavailable",
    }), expect.any(AbortSignal));
  });

  it("accepts trusted visible caption evidence without touching local media", async () => {
    const mediaProvider = { acquire: vi.fn(async () => undefined) };
    const transcriptService = new TranscriptService({
      allowLocalAudio: true,
      mediaProvider,
      asr: { transcribe: vi.fn(async () => ({ text: "不应使用", language: "zh" })) },
    });
    const { service } = harness({
      transcriptService,
      resolution: { visibleCaption: "页面中真实可见的字幕", body: null, playback: "normal", localAudioOptIn: true },
    });

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toMatchObject({
      completeness: "full",
      sourceText: { mode: "caption", text: "页面中真实可见的字幕" },
    });
    expect(mediaProvider.acquire).not.toHaveBeenCalled();
  });

  it("uses the resolver-bound transcript context instead of an unrelated media provider", async () => {
    const unrelated = { acquire: vi.fn(async () => ({ mode: "caption" as const, text: "错误页面字幕", language: null, warnings: [] })) };
    const selected = { acquire: vi.fn(async () => ({ mode: "asr" as const, text: "所选视频 ASR", language: "zh", warnings: [] })) };
    const { service } = harness({
      transcriptService: unrelated,
      contextTranscriptService: selected,
      resolution: { visibleCaption: null, body: null, playback: "normal", localAudioOptIn: true },
    });

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toMatchObject({
      sourceText: { mode: "asr", text: "所选视频 ASR" },
    });
    expect(selected.acquire).toHaveBeenCalledOnce();
    expect(unrelated.acquire).not.toHaveBeenCalled();
  });

  it("uses opted-in normal-playback media through the configured TranscriptService ASR path", async () => {
    const dispose = vi.fn(async () => undefined);
    const mediaProvider = { acquire: vi.fn(async () => undefined) };
    const asr = { transcribe: vi.fn(async () => ({ text: "本地 ASR 识别原文", language: "zh" })) };
    const transcriptService = new TranscriptService({
      allowLocalAudio: true,
      mediaProvider,
      asr,
      createLease: async () => ({ path: "C:\\Temp\\radar-owned\\audio.wav", dispose }),
    });
    const { service } = harness({
      transcriptService,
      resolution: { visibleCaption: null, body: null, playback: "normal", localAudioOptIn: true },
    });

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toMatchObject({
      completeness: "full",
      sourceText: { mode: "asr", text: "本地 ASR 识别原文" },
    });
    expect(mediaProvider.acquire).toHaveBeenCalledOnce();
    expect(asr.transcribe).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("bounds a stuck trusted-source dispose before continuing analysis", async () => {
    vi.useFakeTimers();
    try {
      let markDisposeStarted!: () => void;
      const disposeStarted = new Promise<void>((resolve) => { markDisposeStarted = resolve; });
      const dispose = vi.fn(() => {
        markDisposeStarted();
        return new Promise<void>(() => undefined);
      });
      const { service, repository } = harness({ dispose, sourceDisposeTimeoutMs: 50 });
      const analysis = service.analyze("douyin:video-001", new AbortController().signal);
      let analysisSettled = false;
      void analysis.then(() => { analysisSettled = true; }, () => { analysisSettled = true; });
      await disposeStarted;

      await vi.advanceTimersByTimeAsync(50);
      await Promise.resolve();

      expect(analysisSettled).toBe(true);
      expect(repository.saveAnalysis).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("defaults to safe metadata-only when no trusted resolver exists", async () => {
    const mediaProvider = { acquire: vi.fn(async () => undefined) };
    const transcriptService = new TranscriptService({
      allowLocalAudio: true,
      mediaProvider,
      asr: { transcribe: vi.fn(async () => ({ text: "不应使用", language: "zh" })) },
    });
    const { service } = harness({
      noResolver: true,
      found: { ...video, body: "这是一段足以被正文规则误判为完整脚本的数据库历史正文内容。" },
      transcriptService,
    });

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toMatchObject({
      completeness: "basic",
      sourceText: { mode: "metadata-only", text: null },
      script: null,
      warnings: expect.arrayContaining(["trusted-source-unavailable", "full-transcript-unavailable"]),
    });
    expect(mediaProvider.acquire).not.toHaveBeenCalled();
  });

  it("forces metadata-only output to basic with null source and script plus explicit warnings", async () => {
    const { service } = harness({
      transcript: { mode: "metadata-only", text: null, language: null, warnings: ["local-asr-unavailable", "full-transcript-unavailable"] },
    });

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toMatchObject({
      completeness: "basic",
      sourceText: { mode: "metadata-only", text: null },
      script: null,
      warnings: ["local-asr-unavailable", "full-transcript-unavailable", "metadata-only-analysis"],
    });
  });

  it("repairs malformed model JSON exactly once and persists only the repaired result", async () => {
    const { service, modelRuntime, repository } = harness({ responses: ["not-json SECRET", JSON.stringify(aiPayload)] });

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toMatchObject({ summary: aiPayload.summary });
    expect(modelRuntime.generate).toHaveBeenCalledTimes(2);
    expect(modelRuntime.generate.mock.calls[1]?.[0].prompt).toContain("只返回符合所给 schema 的严格 JSON");
    expect(modelRuntime.generate.mock.calls[1]?.[0].prompt).toContain('"reusableFormula":"string"');
    expect(JSON.stringify(repository.saveAnalysis.mock.calls)).not.toContain("not-json SECRET");
  });

  it("returns a typed failure after the single schema-repair attempt also fails", async () => {
    const { service, modelRuntime, repository } = harness({ responses: ["{}", "still invalid"] });

    await expect(service.analyze("douyin:video-001", new AbortController().signal)).rejects.toBeInstanceOf(AnalysisGenerationError);
    expect(modelRuntime.generate).toHaveBeenCalledTimes(2);
    expect(repository.saveAnalysis).not.toHaveBeenCalled();
  });

  it("does not invent a script from metadata when no caption or ASR exists", async () => {
    const { service } = harness({
      transcript: { mode: "metadata-only", text: null, language: null, warnings: ["full-transcript-unavailable"] },
      responses: [JSON.stringify({ ...aiPayload, script: "invented" })],
    });

    await expect(service.analyze("douyin:video-001", new AbortController().signal).then((stored) => stored.analysis)).resolves.toMatchObject({ script: null });
  });

  it("fails safely for a missing or wrong-platform video key before transcript or model work", async () => {
    const missing = harness({ found: null });

    await expect(missing.service.analyze("xiaohongshu:video-001", new AbortController().signal)).rejects.toBeInstanceOf(VideoNotFoundError);
    expect(missing.fakeTranscriptService.acquire).not.toHaveBeenCalled();
    expect(missing.modelRuntime.generate).not.toHaveBeenCalled();
  });

  it("honors aborts before transcript, after transcript, after model, and before repair/persist", async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const before = harness();
    await expect(before.service.analyze("douyin:video-001", alreadyAborted.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(before.repository.findVideoByStableKey).not.toHaveBeenCalled();

    const afterTranscriptController = new AbortController();
    const afterTranscript = harness({ afterTranscript: () => afterTranscriptController.abort() });
    await expect(afterTranscript.service.analyze("douyin:video-001", afterTranscriptController.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(afterTranscript.modelRuntime.generate).not.toHaveBeenCalled();

    const afterResolverController = new AbortController();
    const afterResolver = harness({ afterResolver: () => afterResolverController.abort() });
    await expect(afterResolver.service.analyze("douyin:video-001", afterResolverController.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(afterResolver.fakeTranscriptService.acquire).not.toHaveBeenCalled();

    const afterModelController = new AbortController();
    const afterModel = harness({ afterGenerate: () => afterModelController.abort() });
    await expect(afterModel.service.analyze("douyin:video-001", afterModelController.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(afterModel.repository.saveAnalysis).not.toHaveBeenCalled();

    const beforeRepairController = new AbortController();
    const beforeRepair = harness({ responses: ["invalid"], afterGenerate: () => beforeRepairController.abort() });
    await expect(beforeRepair.service.analyze("douyin:video-001", beforeRepairController.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(beforeRepair.modelRuntime.generate).toHaveBeenCalledOnce();
    expect(beforeRepair.repository.saveAnalysis).not.toHaveBeenCalled();
  });
});
