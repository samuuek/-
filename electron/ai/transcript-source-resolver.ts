import type { Page } from "playwright";
import type { VideoRecord } from "../../src/domain/video";
import type { TranscriptSourceResolver, TrustedTranscriptSource } from "../../src/services/analysis-service";
import { TranscriptService } from "./transcript-service";
import type { PersistentBrowserContext } from "../browser/session-manager";

interface SessionSource { getContext(platform: VideoRecord["platform"]): Promise<PersistentBrowserContext | null> }
interface ResolverOptions { sessionManager: SessionSource }

function assertOfficialVideoUrl(video: VideoRecord): void {
  let url: URL;
  try { url = new URL(video.canonicalUrl); } catch { throw new Error("unsafe-video-url"); }
  const expected = video.platform === "douyin" ? "www.douyin.com" : "www.xiaohongshu.com";
  if (url.protocol !== "https:" || url.hostname !== expected || url.username !== "" || url.password !== "") throw new Error("unsafe-video-url");
}

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Transcript source resolution cancelled", "AbortError");
}

async function visibleEvidence(page: Page): Promise<{ caption: string | null; body: string | null }> {
  return page.evaluate(() => {
    const text = (selectors: string[]) => selectors.map((selector) => document.querySelector(selector)?.textContent?.trim() ?? "").find(Boolean) ?? null;
    return {
      caption: text(["[data-e2e=video-desc]", "[data-testid=video-caption]", ".video-info-detail", ".note-text"]),
      body: text(["article", "main", "[data-e2e=video-desc]", ".desc", ".content"]),
    };
  });
}

function bounded(value: string | null): string | null {
  const normalized = value?.replace(/\s+/g, " ").trim() ?? "";
  return normalized === "" ? null : normalized.slice(0, 20_000);
}

export class TranscriptSourceResolverImpl implements TranscriptSourceResolver {
  readonly #options: ResolverOptions;
  readonly #metadataService = new TranscriptService({ allowLocalAudio: false });

  constructor(options: ResolverOptions) { this.#options = options; }

  async resolve(video: VideoRecord, signal: AbortSignal): Promise<TrustedTranscriptSource> {
    assertOfficialVideoUrl(video); abortIfNeeded(signal);
    const context = await this.#options.sessionManager.getContext(video.platform);
    abortIfNeeded(signal);
    if (context?.newPage === undefined) return this.fallback(video);
    const page = await context.newPage();
    try {
      abortIfNeeded(signal);
      await page.goto(video.canonicalUrl, { waitUntil: "domcontentloaded", timeout: 15_000 });
      abortIfNeeded(signal);
      const evidence = await visibleEvidence(page);
      abortIfNeeded(signal);
      return { visibleCaption: bounded(evidence.caption), body: bounded(evidence.body ?? video.body), playback: "unavailable", localAudioOptIn: false, transcriptService: this.#metadataService };
    } catch (error) {
      if (signal.aborted || (error as { name?: unknown }).name === "AbortError") throw new DOMException("Transcript source resolution cancelled", "AbortError");
      return this.fallback(video);
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  private fallback(video: VideoRecord): TrustedTranscriptSource {
    return { visibleCaption: null, body: bounded(video.body), playback: "unavailable", localAudioOptIn: false, transcriptService: this.#metadataService };
  }
}
