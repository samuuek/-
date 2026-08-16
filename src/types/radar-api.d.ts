import type {
  SearchProgress,
  SearchRequest,
  SearchTerminalOutcome,
} from "../connectors/platform-connector";
import type { SearchResultRecord } from "../domain/video";
import type { Platform } from "../domain/video";

export type AccountStatus = "logged-out" | "authenticated" | "expired" | "verification-required";
export type PlatformAccountStatuses = Record<Platform, AccountStatus>;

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
  | { status: "busy"; activeJobId: string };

export interface RadarApi {
  accounts?: {
    getStatus(platform: Platform): Promise<AccountStatus>;
    openLogin(platform: Platform): Promise<AccountStatus>;
    clearSession(platform: Platform): Promise<void>;
  };
  search: {
    start(request: SearchRequest): Promise<SearchStartResult>;
    cancel(jobId: string): Promise<{ cancelled: boolean }>;
    listResults(query: ResultPageQuery): Promise<ResultPage>;
    onProgress(listener: (event: SearchProgressEvent) => void): () => void;
  };
}

declare global {
  interface Window {
    radar: RadarApi;
  }
}

export {};
