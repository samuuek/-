import type {
  SearchDiagnosticCode,
  SearchProgress,
  SearchRequest,
  SearchStopReason,
  SearchTerminalOutcome,
} from "../connectors/platform-connector";
import type { SearchResultRecord } from "../domain/video";
import type { Platform } from "../domain/video";
import type { TrendingRequest } from "../domain/trending";
import type { TrendingProgress, TrendingSnapshot } from "../services/trending-service";

export type AccountStatus = "logged-out" | "authenticated" | "expired" | "verification-required";
export type PlatformAccountStatuses = Record<Platform, AccountStatus>;
export type ModelStatus = "not-installed" | "stopped" | "ready" | "error";

export interface LocalModelInfo {
  name: string;
  estimatedSizeBytes: number;
  modifiedAt: string | null;
}

export interface LocalModelHealth {
  status: { state: ModelStatus; selectedModel: string };
  configuration: { endpoint: string; selectedModel: string; storageDirectory: string };
}

export interface ResultPageQuery {
  jobId?: string;
  limit: number;
  offset: number;
}

export interface ResultPage {
  items: SearchResultRecord[];
  total: number;
}

export interface SearchProgressEvent {
  jobId: string;
  progress: SearchProgress;
  outcome: SearchTerminalOutcome | null;
}

export type SearchStartResult =
  | { status: "started"; jobId: string }
  | { status: "busy"; activeJobId: string }
  | { status: "shutting-down" };

export type SearchResumeResult =
  | { status: "resumed"; jobId: string }
  | { status: "busy"; activeJobId: string }
  | { status: "not-resumable" }
  | { status: "shutting-down" };

export type OpenRecoveryWindowResult =
  | { status: "focused" | "opened-login" }
  | { status: "not-resumable" };

export interface SearchRecoveryNoticeState {
  jobId: string;
  platform: Platform;
  reason: SearchStopReason;
  scanned: number;
  matched: number;
  preservedCount: number;
  pageUrl: string | null;
  diagnostic: SearchDiagnosticCode;
  resumable: boolean;
}

export interface RadarApi {
  accounts?: {
    getStatus(platform: Platform): Promise<AccountStatus>;
    openLogin(platform: Platform): Promise<AccountStatus>;
    clearSession(platform: Platform): Promise<void>;
  };
  search: {
    start(request: SearchRequest): Promise<SearchStartResult>;
    resume(jobId: string): Promise<SearchResumeResult>;
    openRecoveryWindow(jobId: string): Promise<OpenRecoveryWindowResult>;
    cancel(jobId: string): Promise<{ cancelled: boolean }>;
    getLatestRecovery(): Promise<SearchRecoveryNoticeState | null>;
    listResults(query: ResultPageQuery): Promise<ResultPage>;
    onProgress(listener: (event: SearchProgressEvent) => void): () => void;
  };
  trending?: {
    discover(request: TrendingRequest): Promise<TrendingStartResult>;
    cancel(jobId: string): Promise<{ cancelled: boolean }>;
    latest(request: TrendingRequest): Promise<TrendingSnapshot | null>;
    onProgress(listener: (event: TrendingProgressEvent) => void): () => void;
  };
  analysis?: {
    health(): Promise<LocalModelHealth>;
    models(): Promise<LocalModelInfo[]>;
    generate(request: { taskId: string; model: string; prompt: string }): Promise<
      | { status: "completed"; result: { model: string; response: string } }
      | { status: "busy"; activeTaskId: string }
      | { status: "shutting-down" }
    >;
    cancel(request: { taskId: string }): Promise<{ cancelled: boolean }>;
  };
}

export type TrendingStartResult =
  | { status: "started"; jobId: string; request: TrendingRequest }
  | { status: "busy"; activeJobId: string; request: TrendingRequest }
  | { status: "shutting-down" };

export interface TrendingProgressEvent {
  jobId: string;
  request: TrendingRequest;
  progress: TrendingProgress;
  snapshot: TrendingSnapshot | null;
  error?: "discovery-failed";
}

declare global {
  interface Window {
    radar: RadarApi;
  }
}

export {};
