import type { TrendingRequest } from "../domain/trending";
import type { Platform, VideoRecord } from "../domain/video";

/** Reads only normally visible discovery content from one authenticated platform page. */
export interface TrendingConnector {
  readonly platform: Platform;
  readonly version: string;
  discover(request: TrendingRequest, signal: AbortSignal): AsyncIterable<VideoRecord>;
}
