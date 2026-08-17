import type { Page } from "playwright";
import type { VideoRecord } from "../../src/domain/video";
import type { TranscriptSourceResolver, TrustedTranscriptSource } from "../../src/services/analysis-service";
import { TranscriptService } from "./transcript-service";
import type { PersistentBrowserContext } from "../browser/session-manager";
import { VisiblePlaybackMediaProvider } from "./visible-playback-media-provider";
import type { AsrSidecar } from "./asr-sidecar";
import {
  detectAnalysisEvidencePageState,
  isExpectedAnalysisVideoRoute,
  type AnalysisVisibleEvidence,
} from "./analysis-evidence-page-state";
import {
  awaitConnectorAbortable,
  closeConnectorPage,
  openConnectorPage,
} from "../../src/connectors/shared/page-lifecycle";

interface SessionSource { getContext(platform: VideoRecord["platform"]): Promise<PersistentBrowserContext | null> }
interface ResolverOptions {
  sessionManager: SessionSource;
  localAsr?: AsrSidecar | null;
  hydrationTimeoutMs?: number;
  hydrationPollMs?: number;
  pageOperationTimeoutMs?: number;
  pageCleanupTimeoutMs?: number;
}
interface ResolveOptions { allowLocalAudio: boolean }
export type VisiblePageEvidence = AnalysisVisibleEvidence;
interface AnalysisPageInspection { url: string; title: string; text: string; evidence: VisiblePageEvidence; hasSkeleton: boolean }

function bounded(value: string | null): string | null {
  const normalized = value?.replace(/\s+/g, " ").trim() ?? "";
  return normalized === "" ? null : normalized.slice(0, 20_000);
}

export function collectAnalysisPageInspection(
  input: { platform: VideoRecord["platform"] },
  root: Document = document,
  url: string = location.href,
  title: string = document.title,
): AnalysisPageInspection {
  const visible = (element: Element): boolean => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    for (let current: Element | null = element; current !== null; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    }
    const check = (element as Element & { checkVisibility?: () => boolean }).checkVisibility;
    return typeof check !== "function" || check.call(element);
  };
  const firstText = (selectors: string[]): string | null => {
    for (const selector of selectors) {
      for (const element of root.querySelectorAll(selector)) {
        if (visible(element)) { const text = element.textContent?.trim() ?? ""; if (text !== "") return text; }
      }
    }
    return null;
  };
  const runtimePlatform = (input as { platform?: unknown } | null | undefined)?.platform;
  let selectors: { caption: string[]; body: string[] } | null = null;
  switch (runtimePlatform) {
    case "douyin":
      selectors = {
        caption: ["[data-e2e=video-desc]"],
        body: [".video-info-detail"],
      };
      break;
    case "xiaohongshu":
      selectors = {
        caption: ["[data-testid=video-caption]"],
        body: ["[data-testid=note-content]", ".note-content", ".note-text"],
      };
      break;
    default:
      selectors = null;
      break;
  }
  const evidence = {
    caption: selectors === null ? null : firstText(selectors.caption),
    body: selectors === null ? null : firstText(selectors.body),
    hasVisibleVideo: selectors !== null && [...root.querySelectorAll("video")].some(visible),
  };
  const hasSkeleton = [...root.querySelectorAll("[aria-busy=true],.skeleton,[class*=skeleton],[class*=loading]")].some(visible);
  return { url, title, text: root.body?.textContent ?? "", evidence, hasSkeleton };
}

export function collectVisiblePageEvidence(
  root: Document,
  platform: VideoRecord["platform"],
): VisiblePageEvidence {
  return collectAnalysisPageInspection({ platform }, root, "", "").evidence;
}

function assertSelectedUrl(video: VideoRecord): void {
  if (!isExpectedAnalysisVideoRoute(video, video.canonicalUrl)) throw new Error("unsafe-video-url");
}

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Transcript source resolution cancelled", "AbortError");
}

function positive(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

function abortableDelay(durationMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException("Transcript source resolution cancelled", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, durationMs);
    const onAbort = () => { clearTimeout(timer); reject(new DOMException("Transcript source resolution cancelled", "AbortError")); };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function awaitBounded<T>(operation: Promise<T>, deadline: number, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException("Transcript source resolution cancelled", "AbortError"));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => { if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener("abort", onAbort); callback(); };
    const onAbort = () => finish(() => reject(new DOMException("Transcript source resolution cancelled", "AbortError")));
    const timer = setTimeout(() => finish(() => reject(new Error("analysis-page-deadline"))), Math.max(0, deadline - Date.now()));
    signal.addEventListener("abort", onAbort, { once: true });
    void operation.then((value) => finish(() => resolve(value)), (error: unknown) => finish(() => reject(error)));
  });
}

export class TranscriptSourceResolverImpl implements TranscriptSourceResolver {
  readonly #options: ResolverOptions;
  constructor(options: ResolverOptions) { this.#options = options; }

  async resolve(video: VideoRecord, signal: AbortSignal, request: ResolveOptions = { allowLocalAudio: false }): Promise<TrustedTranscriptSource> {
    assertSelectedUrl(video); abortIfNeeded(signal);
    let page: Page | null = null;
    let pageOwnedBySource = false;
    try {
      const context = await awaitConnectorAbortable(
        () => this.#options.sessionManager.getContext(video.platform),
        signal,
        { timeoutMs: this.#options.pageOperationTimeoutMs },
      );
      abortIfNeeded(signal);
      if (context?.newPage === undefined) return this.fallback(request.allowLocalAudio);
      page = await openConnectorPage(
        () => context.newPage!(),
        signal,
        {
          operationTimeoutMs: this.#options.pageOperationTimeoutMs,
          cleanupTimeoutMs: this.#options.pageCleanupTimeoutMs,
        },
      );
      await awaitBounded(page.goto(video.canonicalUrl, { waitUntil: "domcontentloaded", timeout: 15_000 }), Date.now() + 15_000, signal); abortIfNeeded(signal);
      const finalUrl = page.url();
      if (!isExpectedAnalysisVideoRoute(video, finalUrl)) return this.fallback(request.allowLocalAudio);
      const deadline = Date.now() + positive(this.#options.hydrationTimeoutMs, 2_000);
      const pollMs = positive(this.#options.hydrationPollMs, 100);
      let visible: VisiblePageEvidence | null = null;
      while (visible === null) {
        abortIfNeeded(signal);
        const inspection = await awaitBounded(
          page.evaluate(collectAnalysisPageInspection as unknown as (arg: { platform: VideoRecord["platform"] }) => AnalysisPageInspection, { platform: video.platform }),
          deadline,
          signal,
        ); abortIfNeeded(signal);
        if (Date.now() >= deadline) return this.fallback(request.allowLocalAudio);
        const candidate = { caption: bounded(inspection.evidence.caption), body: bounded(inspection.evidence.body), hasVisibleVideo: inspection.evidence.hasVisibleVideo };
        const state = detectAnalysisEvidencePageState({ video, url: inspection.url, title: inspection.title, text: inspection.text, evidence: candidate, hasSkeleton: inspection.hasSkeleton });
        if (state === "content") visible = candidate;
        else if (state !== "shell" || Date.now() >= deadline) return this.fallback(request.allowLocalAudio);
        else await abortableDelay(Math.min(pollMs, Math.max(1, deadline - Date.now())), signal);
      }
      if (visible.caption === null && visible.body === null && !visible.hasVisibleVideo) return this.fallback(request.allowLocalAudio);
      const audioService = new TranscriptService({
        allowLocalAudio: request.allowLocalAudio,
        ...(request.allowLocalAudio && this.#options.localAsr !== null && this.#options.localAsr !== undefined
          ? { mediaProvider: new VisiblePlaybackMediaProvider(page), asr: this.#options.localAsr }
          : {}),
      });
      if (request.allowLocalAudio) pageOwnedBySource = true;
      const ownedPage = page;
      return {
        visibleCaption: visible.caption, body: visible.body,
        playback: visible.hasVisibleVideo ? "normal" : "unavailable",
        localAudioOptIn: request.allowLocalAudio,
        transcriptService: audioService,
        ...(request.allowLocalAudio ? {
          dispose: () => closeConnectorPage(ownedPage, {
            timeoutMs: this.#options.pageCleanupTimeoutMs,
          }).catch(() => undefined),
        } : {}),
      };
    } catch (error) {
      if (signal.aborted || (error as { name?: unknown }).name === "AbortError") throw new DOMException("Transcript source resolution cancelled", "AbortError");
      return this.fallback(request.allowLocalAudio);
    } finally {
      if (page !== null && !pageOwnedBySource) {
        await closeConnectorPage(page, { timeoutMs: this.#options.pageCleanupTimeoutMs }).catch(() => undefined);
      }
    }
  }

  private fallback(allowLocalAudio: boolean): TrustedTranscriptSource {
    return {
      visibleCaption: null, body: null, playback: "unavailable", localAudioOptIn: allowLocalAudio,
      transcriptService: new TranscriptService({ allowLocalAudio }),
    };
  }
}
