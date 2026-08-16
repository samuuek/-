import type { Platform, SearchFilters, VideoRecord } from "../domain/video";

export interface SearchRequest {
  query: string;
  hashtags: string[];
  filters: SearchFilters;
}

export interface SearchProgress {
  platform: Platform;
  scanned: number;
  matched: number;
  phase: "checking-login" | "searching" | "paused" | "complete";
}

export interface PlatformConnector {
  readonly platform: Platform;
  checkLogin(signal: AbortSignal): Promise<"authenticated" | "expired">;
  search(request: SearchRequest, signal: AbortSignal): AsyncIterable<VideoRecord>;
}
