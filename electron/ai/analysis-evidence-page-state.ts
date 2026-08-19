import type { VideoRecord } from "../../src/domain/video";
import {
  hasEmptyPageSignal,
  hasExplicitUnsupportedPageSignal,
  hasLoggedOutPageSignal,
  hasVerificationPageSignal,
} from "../../src/connectors/shared/page-state";

export type AnalysisEvidencePageState = "content" | "logged-out" | "verification" | "empty" | "unsupported" | "shell";
export interface AnalysisVisibleEvidence { caption: string | null; body: string | null; hasVisibleVideo: boolean }
interface Input {
  video: VideoRecord;
  url: string;
  title: string;
  text: string;
  evidence: AnalysisVisibleEvidence;
  hasSkeleton: boolean;
}

const DETAIL_EMPTY_SIGNAL = /(?:作品|视频|笔记|内容)\s*(?:不\s*存\s*在|已\s*删\s*除|已\s*失\s*效|无\s*法\s*查\s*看)|(?:content|video|note)\s+(?:not\s+found|unavailable|deleted)/iu;

export function isExpectedAnalysisVideoRoute(video: VideoRecord, rawUrl: string): boolean {
  try {
    const selected = new URL(video.canonicalUrl); const current = new URL(rawUrl);
    const host = video.platform === "douyin" ? "www.douyin.com" : "www.xiaohongshu.com";
    for (const url of [selected, current]) {
      if (url.protocol !== "https:" || url.hostname !== host || url.username !== "" || url.password !== "") return false;
    }
    const prefix = video.platform === "douyin" ? "/video/" : "/explore/";
    const selectedPath = decodeURIComponent(selected.pathname).replace(/\/$/, "");
    const currentPath = decodeURIComponent(current.pathname).replace(/\/$/, "");
    if (video.platformVideoId === null) {
      const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`^${escapedPrefix}[^/]+$`).test(selectedPath) && currentPath === selectedPath;
    }
    const decodedId = decodeURIComponent(video.platformVideoId);
    if (decodedId === "" || decodedId.includes("/") || decodedId.includes("\\")) return false;
    const expectedPath = `${prefix}${decodedId}`;
    return selectedPath === expectedPath && currentPath === expectedPath;
  } catch { return false; }
}

export function detectAnalysisEvidencePageState(input: Input): AnalysisEvidencePageState {
  const signals = { url: input.url, title: input.title, text: input.text };
  if (hasVerificationPageSignal(signals)) return "verification";
  if (hasLoggedOutPageSignal(signals)) return "logged-out";
  if (hasExplicitUnsupportedPageSignal(signals)) return "unsupported";
  if (hasEmptyPageSignal(signals) || DETAIL_EMPTY_SIGNAL.test(`${input.title}\n${input.text}`)) return "empty";
  if (!isExpectedAnalysisVideoRoute(input.video, input.url)) return "unsupported";
  if (input.hasSkeleton) return "shell";
  if (input.evidence.caption !== null || input.evidence.body !== null || input.evidence.hasVisibleVideo) return "content";
  return "shell";
}
