import type {
  SearchProgress,
  SearchRequest,
  SearchTerminalOutcome,
} from "../connectors/platform-connector";
import type { SearchResultRecord } from "../domain/video";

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
