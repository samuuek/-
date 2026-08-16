import type { Platform, VideoRecord } from "../domain/video";
import type { PlatformConnector, SearchRequest } from "./platform-connector";

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) {
    return;
  }

  const error = new Error("Search aborted");
  error.name = "AbortError";
  throw error;
}

export class MockConnector implements PlatformConnector {
  constructor(
    readonly platform: Platform,
    private readonly records: readonly VideoRecord[],
    private readonly loginState: "authenticated" | "expired" = "authenticated",
    private readonly recordDelayMs = 0,
  ) {}

  async checkLogin(signal: AbortSignal): Promise<"authenticated" | "expired"> {
    throwIfAborted(signal);
    return this.loginState;
  }

  async *search(_request: SearchRequest, signal: AbortSignal): AsyncIterable<VideoRecord> {
    for (const record of this.records) {
      if (this.recordDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.recordDelayMs));
      }
      throwIfAborted(signal);
      yield record;
    }
  }
}
