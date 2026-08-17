import type { Platform, VideoRecord } from "../domain/video";
import { ConnectorPauseError } from "../../electron/browser/browser-policy";
import type { PlatformConnector, SearchDiagnosticCode, SearchRequest } from "./platform-connector";

export interface MockConnectorRecoveryOptions {
  pauseOnceWhenQueryIncludes: string;
  pauseAfterRecords: number;
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) {
    return;
  }

  const error = new Error("Search aborted");
  error.name = "AbortError";
  throw error;
}

export class MockConnector implements PlatformConnector {
  private hasPaused = false;

  constructor(
    readonly platform: Platform,
    private readonly records: readonly VideoRecord[],
    private readonly loginState: "authenticated" | "expired" = "authenticated",
    private readonly recordDelayMs = 0,
    private readonly recovery?: MockConnectorRecoveryOptions,
  ) {}

  async checkLogin(signal: AbortSignal): Promise<"authenticated" | "expired"> {
    throwIfAborted(signal);
    return this.loginState;
  }

  async *search(request: SearchRequest, signal: AbortSignal): AsyncIterable<VideoRecord> {
    const shouldPause = this.recovery !== undefined
      && !this.hasPaused
      && request.query.includes(this.recovery.pauseOnceWhenQueryIncludes);
    let yielded = 0;
    for (const record of this.records) {
      if (this.recordDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.recordDelayMs));
      }
      throwIfAborted(signal);
      yield record;
      yielded += 1;
      if (shouldPause && yielded >= Math.max(1, this.recovery!.pauseAfterRecords)) {
        this.hasPaused = true;
        throw new ConnectorPauseError("verification-required", {
          platform: this.platform,
          diagnostic: `${this.platform}-verification-required` as SearchDiagnosticCode,
          pageUrl: this.platform === "douyin"
            ? "https://www.douyin.com/search"
            : "https://www.xiaohongshu.com/search_result",
        });
      }
    }
  }
}
