import type { Platform, SearchFilters, VideoRecord } from "../domain/video";

export interface SearchRequest {
  query: string;
  hashtags: string[];
  filters: SearchFilters;
}

export type SearchTerminalReason =
  | { code: "login-expired"; platform: Platform }
  | { code: "platform-error"; platform: Platform }
  | { code: "cancelled-by-user" };

export type SearchTerminalOutcome =
  | { status: "completed"; reason: null }
  | { status: "paused"; reason: Extract<SearchTerminalReason, { code: "login-expired" }> }
  | { status: "cancelled"; reason: Extract<SearchTerminalReason, { code: "cancelled-by-user" }> }
  | { status: "failed"; reason: Extract<SearchTerminalReason, { code: "platform-error" }> };

export interface SearchProgress {
  platform: Platform;
  scanned: number;
  matched: number;
  phase: "checking-login" | "searching" | "paused" | "complete" | "cancelled" | "failed";
  reason?: SearchTerminalReason;
}

export interface PlatformConnector {
  readonly platform: Platform;
  checkLogin(signal: AbortSignal): Promise<"authenticated" | "expired">;
  search(request: SearchRequest, signal: AbortSignal): AsyncIterable<VideoRecord>;
}
