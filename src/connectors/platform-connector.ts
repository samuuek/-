import type { Platform, SearchFilters, VideoRecord } from "../domain/video";

export interface SearchRequest {
  query: string;
  hashtags: string[];
  filters: SearchFilters;
}

export const SEARCH_DIAGNOSTIC_CODES = [
  "douyin-login-expired",
  "douyin-verification-required",
  "douyin-unsupported-page",
  "douyin-platform-error",
  "douyin-search-card-selector-missing",
  "douyin-search-card-invalid",
  "douyin-search-no-valid-card",
  "xiaohongshu-login-expired",
  "xiaohongshu-verification-required",
  "xiaohongshu-unsupported-page",
  "xiaohongshu-platform-error",
  "xiaohongshu-search-card-selector-missing",
  "xiaohongshu-search-card-invalid",
  "xiaohongshu-search-no-valid-card",
] as const;

export type SearchDiagnosticCode = typeof SEARCH_DIAGNOSTIC_CODES[number];
export type SearchPlatformState = "pending" | "running" | "paused" | "completed" | "failed" | "skipped";
export type SearchStopReason = "login-expired" | "verification-required" | "unsupported-page" | "platform-error";

export interface SearchRecoveryCheckpoint {
  platform: Platform;
  resumeCursor: {
    platform: Platform;
    uniqueScanned: number;
    uniqueMatched: number;
  };
  completedPlatforms: Platform[];
  platformStates: Record<Platform, SearchPlatformState>;
  stopReason: SearchStopReason;
  pageUrl: string | null;
  diagnostic: SearchDiagnosticCode;
  resumable: boolean;
}

export type PlatformSearchCursor = SearchRecoveryCheckpoint["resumeCursor"] & { seenKeys: string[] };

interface SearchTerminalDiagnostic {
  diagnostic?: SearchDiagnosticCode;
  pageUrl?: string | null;
}

export type SearchTerminalReason =
  | ({ code: "login-expired"; platform: Platform } & SearchTerminalDiagnostic)
  | ({ code: "verification-required"; platform: Platform } & SearchTerminalDiagnostic)
  | ({ code: "platform-error"; platform: Platform } & SearchTerminalDiagnostic)
  | { code: "cancelled-by-user" };

export type SearchTerminalOutcome =
  | { status: "completed"; reason: null }
  | { status: "paused"; reason: Extract<SearchTerminalReason, { code: "login-expired" | "verification-required" }> }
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
  search(request: SearchRequest, signal: AbortSignal, cursor?: PlatformSearchCursor): AsyncIterable<VideoRecord>;
}
