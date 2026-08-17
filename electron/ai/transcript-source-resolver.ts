import type { Page } from "playwright";
import type { VideoRecord } from "../../src/domain/video";
import type { TranscriptSourceResolver, TrustedTranscriptSource } from "../../src/services/analysis-service";
import { TranscriptService } from "./transcript-service";
import type { PersistentBrowserContext } from "../browser/session-manager";
import { detectPageState, hasExplicitUnsupportedPageSignal } from "../../src/connectors/shared/page-state";
import { VisiblePlaybackMediaProvider } from "./visible-playback-media-provider";
import type { AsrSidecar } from "./asr-sidecar";

interface SessionSource { getContext(platform: VideoRecord["platform"]): Promise<PersistentBrowserContext | null> }
interface ResolverOptions { sessionManager: SessionSource; localAsr?: AsrSidecar | null }
interface ResolveOptions { allowLocalAudio: boolean }
export interface VisiblePageEvidence { caption: string | null; body: string | null; hasVisibleVideo: boolean }

function bounded(value: string | null): string | null {
  const normalized = value?.replace(/\s+/g, " ").trim() ?? "";
  return normalized === "" ? null : normalized.slice(0, 20_000);
}

export function collectVisiblePageEvidence(root: Document = document): VisiblePageEvidence {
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
  return {
    caption: firstText(["[data-e2e=video-desc]", "[data-testid=video-caption]", ".video-info-detail", ".note-text"]),
    body: firstText(["article", "main", ".desc", ".content"]),
    hasVisibleVideo: [...root.querySelectorAll("video")].some(visible),
  };
}

function expectedOfficialRoute(video: VideoRecord, rawFinalUrl: string): boolean {
  try {
    const selected = new URL(video.canonicalUrl); const final = new URL(rawFinalUrl);
    const host = video.platform === "douyin" ? "www.douyin.com" : "www.xiaohongshu.com";
    if (final.protocol !== "https:" || final.hostname !== host || final.username !== "" || final.password !== "") return false;
    if (video.platformVideoId === null) return final.pathname.replace(/\/$/, "") === selected.pathname.replace(/\/$/, "");
    const prefix = video.platform === "douyin" ? "/video/" : "/explore/";
    return decodeURIComponent(final.pathname).replace(/\/$/, "") === `${prefix}${video.platformVideoId}`;
  } catch { return false; }
}

function assertSelectedUrl(video: VideoRecord): void {
  if (!expectedOfficialRoute(video, video.canonicalUrl)) throw new Error("unsafe-video-url");
}

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Transcript source resolution cancelled", "AbortError");
}

export class TranscriptSourceResolverImpl implements TranscriptSourceResolver {
  readonly #options: ResolverOptions;
  constructor(options: ResolverOptions) { this.#options = options; }

  async resolve(video: VideoRecord, signal: AbortSignal, request: ResolveOptions = { allowLocalAudio: false }): Promise<TrustedTranscriptSource> {
    assertSelectedUrl(video); abortIfNeeded(signal);
    const context = await this.#options.sessionManager.getContext(video.platform); abortIfNeeded(signal);
    if (context?.newPage === undefined) return this.fallback(request.allowLocalAudio);
    const page = await context.newPage(); let pageOwnedBySource = false;
    try {
      await page.goto(video.canonicalUrl, { waitUntil: "domcontentloaded", timeout: 15_000 }); abortIfNeeded(signal);
      const finalUrl = page.url();
      if (!expectedOfficialRoute(video, finalUrl)) return this.fallback(request.allowLocalAudio);
      const title = await page.title(); abortIfNeeded(signal);
      const text = await page.evaluate(() => document.body?.textContent ?? "");
      abortIfNeeded(signal);
      const state = detectPageState({ url: finalUrl, title, text });
      if (state === "logged-out" || state === "verification"
        || hasExplicitUnsupportedPageSignal({ title, text })) return this.fallback(request.allowLocalAudio);
      const evidence = await page.evaluate(collectVisiblePageEvidence as unknown as (arg: void) => VisiblePageEvidence, undefined);
      abortIfNeeded(signal);
      const visible = { caption: bounded(evidence.caption), body: bounded(evidence.body), hasVisibleVideo: evidence.hasVisibleVideo };
      if (visible.caption === null && visible.body === null && !visible.hasVisibleVideo) return this.fallback(request.allowLocalAudio);
      const audioService = new TranscriptService({
        allowLocalAudio: request.allowLocalAudio,
        ...(request.allowLocalAudio && this.#options.localAsr !== null && this.#options.localAsr !== undefined
          ? { mediaProvider: new VisiblePlaybackMediaProvider(page), asr: this.#options.localAsr }
          : {}),
      });
      if (request.allowLocalAudio) pageOwnedBySource = true;
      return {
        visibleCaption: visible.caption, body: visible.body,
        playback: visible.hasVisibleVideo ? "normal" : "unavailable",
        localAudioOptIn: request.allowLocalAudio,
        transcriptService: audioService,
        ...(request.allowLocalAudio ? { dispose: () => page.close().catch(() => undefined) } : {}),
      };
    } catch (error) {
      if (signal.aborted || (error as { name?: unknown }).name === "AbortError") throw new DOMException("Transcript source resolution cancelled", "AbortError");
      return this.fallback(request.allowLocalAudio);
    } finally {
      if (!pageOwnedBySource) await page.close().catch(() => undefined);
    }
  }

  private fallback(allowLocalAudio: boolean): TrustedTranscriptSource {
    return {
      visibleCaption: null, body: null, playback: "unavailable", localAudioOptIn: allowLocalAudio,
      transcriptService: new TranscriptService({ allowLocalAudio }),
    };
  }
}
