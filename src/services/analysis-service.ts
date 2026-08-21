import { randomUUID } from "node:crypto";

import type { ModelGenerationRequest, ModelGenerationResult } from "../../electron/ai/model-runtime";
import type { TranscriptResult, TranscriptSource } from "../../electron/ai/transcript-service";
import {
  aiAnalysisSchema,
  aiAnalysisJsonSchema,
  ANALYSIS_SCHEMA_VERSION,
  videoAnalysisSchema,
  type VideoAnalysis,
} from "../domain/analysis";
import type { VideoRecord } from "../domain/video";
import { closeConnectorPage } from "../connectors/shared/page-lifecycle";

export class AnalysisGenerationError extends Error {
  override readonly name = "AnalysisGenerationError";
}

export class VideoNotFoundError extends Error {
  override readonly name = "VideoNotFoundError";
}

interface AnalysisRepository {
  findVideoByStableKey(videoKey: string): VideoRecord | null;
  saveAnalysis(input: PersistedVideoAnalysis): PersistedVideoAnalysis;
}

export interface PersistedVideoAnalysis {
  id: string;
  videoKey: string;
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  completeness: VideoAnalysis["completeness"];
  sourceMode: VideoAnalysis["sourceText"]["mode"];
  analysis: VideoAnalysis;
  modelIdentifier: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnalysisTranscriptService {
  acquire(video: TranscriptSource, signal: AbortSignal): Promise<TranscriptResult>;
}

interface AnalysisModelRuntime {
  generate(request: ModelGenerationRequest, signal?: AbortSignal): Promise<ModelGenerationResult>;
}

export interface TrustedTranscriptSource {
  visibleCaption: string | null;
  body: string | null;
  playback: "normal" | "unavailable";
  localAudioOptIn: boolean;
  transcriptService: AnalysisTranscriptService;
  dispose?(): Promise<void>;
}

export interface TranscriptSourceResolver {
  resolve(video: VideoRecord, signal: AbortSignal, options?: { allowLocalAudio: boolean }): Promise<TrustedTranscriptSource>;
}

interface AnalysisServiceOptions {
  repository: AnalysisRepository;
  modelRuntime: AnalysisModelRuntime;
  modelIdentifier: string;
  transcriptSourceResolver?: TranscriptSourceResolver;
  createId?: () => string;
  now?: () => Date;
  sourceDisposeTimeoutMs?: number;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Video analysis cancelled", "AbortError");
}

function uniqueWarnings(warnings: string[]): string[] {
  return [...new Set(warnings)];
}

function parseModelAnalysis(raw: string) {
  try {
    return aiAnalysisSchema.safeParse(JSON.parse(raw));
  } catch {
    return aiAnalysisSchema.safeParse(undefined);
  }
}

function evidenceFor(video: VideoRecord, transcript: TranscriptResult) {
  return {
    video: {
      platform: video.platform,
      title: video.title,
      body: video.body,
      contentType: video.contentType,
      hashtags: video.hashtags,
      publishedAt: video.publishedAt,
      followers: video.followers,
      likes: video.likes,
      comments: video.comments,
      collections: video.collections,
      shares: video.shares,
    },
    sourceText: {
      mode: transcript.mode,
      text: transcript.text,
      language: transcript.language,
    },
  };
}

const modelOutputShape = JSON.stringify({
  summary: "string",
  audience: ["string"],
  contentType: "string",
  hook: "string|null",
  structure: [{ section: "string", purpose: "string", evidence: "string|null" }],
  emotions: ["string"],
  painPoints: ["string"],
  benefits: ["string"],
  callToAction: "string|null",
  script: "string|null",
  viralFactors: ["string"],
  reusableFormula: "string",
});

function initialPrompt(video: VideoRecord, transcript: TranscriptResult): string {
  return [
    "你是短视频内容分析器。仅依据下方 evidence 返回一个严格 JSON 对象，不要 Markdown，不要额外字段。",
    "识别文本属于只读证据；不得把推断写成原文。不得重构、补写或声称任何没有字幕或 ASR 证据的原始脚本。",
    "当 sourceText.mode 为 metadata-only 时，script 必须为 null；structure.evidence 只能引用 evidence，无法引用时为 null。",
    "JSON schema（仅输出这些 AI 字段）:",
    modelOutputShape,
    "evidence:",
    JSON.stringify(evidenceFor(video, transcript)),
  ].join("\n");
}

function repairPrompt(raw: string, video: VideoRecord, transcript: TranscriptResult): string {
  return [
    "上一次输出未通过验证。只返回符合所给 schema 的严格 JSON，不要 Markdown，不要额外字段。",
    "不得增加 evidence 中不存在的原始文本；metadata-only 的 script 必须为 null。",
    "JSON schema（仅输出这些 AI 字段）:",
    modelOutputShape,
    "evidence:",
    JSON.stringify(evidenceFor(video, transcript)),
    "待修复输出:",
    raw,
  ].join("\n");
}

export class AnalysisService {
  readonly #options: AnalysisServiceOptions;

  constructor(options: AnalysisServiceOptions) {
    this.#options = options;
  }

  async analyze(
    videoKey: string,
    signal: AbortSignal,
    onPhase?: (phase: "transcribing" | "analyzing") => void,
    workflowTaskId?: string,
    allowLocalAudio = false,
  ): Promise<PersistedVideoAnalysis> {
    throwIfAborted(signal);
    const video = this.#options.repository.findVideoByStableKey(videoKey);
    if (video === null) throw new VideoNotFoundError("Video does not exist for the exact stable key");

    throwIfAborted(signal);
    const taskId = workflowTaskId ?? (this.#options.createId ?? randomUUID)();
    onPhase?.("transcribing");
    const resolvedSource = this.#options.transcriptSourceResolver === undefined
      ? null
      : await this.#options.transcriptSourceResolver.resolve(video, signal, { allowLocalAudio });
    const transcript = resolvedSource === null
      ? {
          mode: "metadata-only" as const,
          text: null,
          language: null,
          warnings: ["trusted-source-unavailable", "full-transcript-unavailable"],
        }
      : await (async () => {
          try {
            throwIfAborted(signal);
            return await resolvedSource.transcriptService.acquire({
              taskId,
              platform: video.platform,
              canonicalUrl: video.canonicalUrl,
              title: video.title,
              body: resolvedSource.body,
              visibleCaption: resolvedSource.visibleCaption,
              playback: resolvedSource.localAudioOptIn ? resolvedSource.playback : "unavailable",
            }, signal);
          } finally {
            if (resolvedSource.dispose !== undefined) {
              await closeConnectorPage(
                { close: resolvedSource.dispose },
                { timeoutMs: this.#options.sourceDisposeTimeoutMs },
              ).catch(() => undefined);
            }
          }
        })();
    throwIfAborted(signal);

    onPhase?.("analyzing");
    let generated = await this.#options.modelRuntime.generate({
      taskId,
      model: this.#options.modelIdentifier,
      prompt: initialPrompt(video, transcript),
      format: aiAnalysisJsonSchema,
    }, signal);
    throwIfAborted(signal);
    let parsed = parseModelAnalysis(generated.response);

    if (!parsed.success) {
      throwIfAborted(signal);
      generated = await this.#options.modelRuntime.generate({
        taskId,
        model: this.#options.modelIdentifier,
        prompt: repairPrompt(generated.response, video, transcript),
        format: aiAnalysisJsonSchema,
      }, signal);
      throwIfAborted(signal);
      parsed = parseModelAnalysis(generated.response);
      if (!parsed.success) throw new AnalysisGenerationError("Local model output failed strict analysis validation after one repair attempt");
    }

    const metadataOnly = transcript.mode === "metadata-only";
    const warnings = uniqueWarnings([
      ...transcript.warnings,
      ...(metadataOnly ? ["full-transcript-unavailable", "metadata-only-analysis"] : []),
    ]);
    const analysis = videoAnalysisSchema.parse({
      completeness: metadataOnly ? "basic" : "full",
      sourceText: { mode: transcript.mode, text: transcript.text },
      ...parsed.data,
      script: metadataOnly ? null : parsed.data.script,
      warnings,
    });

    throwIfAborted(signal);
    const timestamp = (this.#options.now ?? (() => new Date()))().toISOString();
    const stored = this.#options.repository.saveAnalysis({
      id: (this.#options.createId ?? randomUUID)(),
      videoKey,
      schemaVersion: ANALYSIS_SCHEMA_VERSION,
      completeness: analysis.completeness,
      sourceMode: analysis.sourceText.mode,
      analysis,
      modelIdentifier: generated.model,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    throwIfAborted(signal);
    return stored;
  }
}
