import type { SearchProgress, SearchRequest } from "../connectors/platform-connector";
import type { VideoRecord } from "../domain/video";

export interface ResultPageQuery {
  jobId?: string;
  limit: number;
  offset: number;
}

export interface ResultPage {
  items: VideoRecord[];
  total: number;
}

export interface SearchProgressEvent {
  jobId: string;
  progress: SearchProgress;
  done: boolean;
  cancelled: boolean;
}

export interface RadarApi {
  search: {
    start(request: SearchRequest): Promise<{ jobId: string }>;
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
