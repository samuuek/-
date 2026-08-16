import type { Locator, Page } from "playwright";
import {
  BrowserPolicy,
  ConnectorPauseError,
} from "../../../electron/browser/browser-policy";
import type { SessionManager } from "../../../electron/browser/session-manager";
import type { VideoRecord } from "../../domain/video";
import type { PlatformConnector, SearchRequest } from "../platform-connector";
import {
  detectPageState,
  hasExplicitUnsupportedPageSignal,
  type PageState,
} from "../shared/page-state";
import {
  classifyXiaohongshuContentType,
  parseXiaohongshuSearchCard,
  snapshotXiaohongshuSearchCard,
  XiaohongshuCardParseError,
} from "./xiaohongshu-parser";

const XIAOHONGSHU_SEARCH_ORIGIN = "https://www.xiaohongshu.com";
const DEFAULT_PROGRESS_POLL_INTERVAL_MS = 250;
const DEFAULT_INITIAL_POLL_ATTEMPTS = 20;
const DEFAULT_POST_ADVANCE_POLL_ATTEMPTS = 12;
const MAX_PROGRESS_POLL_ATTEMPTS = 20;
const HARD_MAX_SCROLL_ADVANCES = 20;
const HARD_MAX_NO_PROGRESS_ADVANCES = 5;
const XIAOHONGSHU_CARD_SELECTOR = [
  '[data-testid="note-item"]',
  'section[data-v-a264b01a] > div.note-item',
  'div.feeds-container > section.note-item',
].join(",");

type SessionManagerDependency = Pick<SessionManager, "getStatus" | "getContext">;
type BrowserPolicyDependency = Pick<BrowserPolicy, "assertWithinLimit" | "navigateWithRetry" | "waitBeforeNext">;

export interface XiaohongshuConnectorOptions {
  sessionManager: SessionManagerDependency;
  browserPolicy: BrowserPolicyDependency;
  now?: () => Date;
  pollForProgress?: (signal: AbortSignal) => Promise<void>;
  initialPollAttempts?: number;
  postAdvancePollAttempts?: number;
}

export class XiaohongshuSelectorDriftError extends ConnectorPauseError {
  readonly name = "ConnectorPauseError";

  constructor(readonly diagnostic:
    | "xiaohongshu-search-card-selector-missing"
    | "xiaohongshu-search-card-invalid"
    | "xiaohongshu-search-no-valid-card") {
    super("unsupported-page");
  }
}

function abortError(): Error {
  const error = new Error("Xiaohongshu search aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function awaitAbortable<T>(operation: () => PromiseLike<T>, signal: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    let completed = false;
    const complete = (settle: () => void) => {
      if (completed) return;
      completed = true;
      signal.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = () => complete(() => reject(abortError()));
    signal.addEventListener("abort", onAbort, { once: true });
    let pending: PromiseLike<T>;
    try {
      pending = operation();
    } catch (error) {
      complete(() => reject(error));
      return;
    }
    void Promise.resolve(pending).then(
      (value) => complete(() => resolve(value)),
      (error: unknown) => complete(() => reject(error)),
    );
  });
}

function boundedPollAttempts(value: number | undefined, fallback: number): number {
  if (!Number.isSafeInteger(value) || value === undefined || value < 1) return fallback;
  return Math.min(value, MAX_PROGRESS_POLL_ATTEMPTS);
}

function maxScrollAdvances(limit: number): number {
  return Math.min(HARD_MAX_SCROLL_ADVANCES, Math.max(2, limit * 2));
}

function maxNoProgressAdvances(limit: number): number {
  return Math.min(HARD_MAX_NO_PROGRESS_ADVANCES, Math.max(2, Math.ceil(limit / 10)));
}

export function xiaohongshuVideoStableKey(
  record: Pick<VideoRecord, "platformVideoId" | "canonicalUrl">,
): string {
  return record.platformVideoId === null
    ? `url:${record.canonicalUrl}`
    : `id:${record.platformVideoId}`;
}

function defaultPollForProgress(signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(handle);
      signal.removeEventListener("abort", onAbort);
      reject(abortError());
    };
    const handle = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, DEFAULT_PROGRESS_POLL_INTERVAL_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function searchUrl(request: SearchRequest): string {
  const query = request.query.trim();
  const hashtags = request.hashtags
    .map((hashtag) => hashtag.trim().replace(/^#+/, ""))
    .filter((hashtag) => hashtag.length > 0)
    .map((hashtag) => `#${hashtag}`);
  const terms = [query, ...hashtags].filter((term) => term.length > 0).join(" ");
  return `${XIAOHONGSHU_SEARCH_ORIGIN}/search_result?keyword=${encodeURIComponent(terms)}`;
}

function pauseForPageState(state: Exclude<PageState, "content" | "empty">): ConnectorPauseError {
  if (state === "logged-out") return new ConnectorPauseError("login-expired");
  if (state === "verification") return new ConnectorPauseError("verification-required");
  return new ConnectorPauseError("unsupported-page");
}

function isOfficialXiaohongshuHttps(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:"
      && (hostname === "xiaohongshu.com" || hostname.endsWith(".xiaohongshu.com"));
  } catch {
    return false;
  }
}

interface PageAssessment {
  state: PageState;
  transientUnsupported: boolean;
}

async function readPageAssessment(page: Page, signal: AbortSignal): Promise<PageAssessment> {
  throwIfAborted(signal);
  if (!isOfficialXiaohongshuHttps(page.url())) {
    return { state: "unsupported", transientUnsupported: false };
  }
  const [title, text] = await Promise.all([
    awaitAbortable(() => page.title(), signal),
    awaitAbortable(() => page.locator("body").innerText(), signal),
  ]);
  throwIfAborted(signal);
  const state = detectPageState({ url: page.url(), title, text });
  return {
    state,
    transientUnsupported: state === "unsupported" && !hasExplicitUnsupportedPageSignal({ title, text }),
  };
}

async function readPageState(page: Page, signal: AbortSignal): Promise<PageState> {
  return (await readPageAssessment(page, signal)).state;
}

export class XiaohongshuConnector implements PlatformConnector {
  readonly platform = "xiaohongshu" as const;
  private readonly now: () => Date;
  private readonly pollForProgress: (signal: AbortSignal) => Promise<void>;
  private readonly initialPollAttempts: number;
  private readonly postAdvancePollAttempts: number;

  constructor(private readonly options: XiaohongshuConnectorOptions) {
    this.now = options.now ?? (() => new Date());
    this.pollForProgress = options.pollForProgress ?? defaultPollForProgress;
    this.initialPollAttempts = boundedPollAttempts(options.initialPollAttempts, DEFAULT_INITIAL_POLL_ATTEMPTS);
    this.postAdvancePollAttempts = boundedPollAttempts(
      options.postAdvancePollAttempts,
      DEFAULT_POST_ADVANCE_POLL_ATTEMPTS,
    );
  }

  async checkLogin(signal: AbortSignal): Promise<"authenticated" | "expired"> {
    throwIfAborted(signal);
    const status = await this.options.sessionManager.getStatus("xiaohongshu");
    throwIfAborted(signal);
    return status === "authenticated" ? "authenticated" : "expired";
  }

  async *search(request: SearchRequest, signal: AbortSignal): AsyncIterable<VideoRecord> {
    throwIfAborted(signal);
    const limit = request.filters.perPlatformLimit;
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError("Xiaohongshu result limit must be a non-negative safe integer");
    }
    if (limit === 0) return;

    const context = await this.options.sessionManager.getContext("xiaohongshu");
    throwIfAborted(signal);
    if (context === null) throw new ConnectorPauseError("login-expired");
    if (context.newPage === undefined) throw new ConnectorPauseError("unsupported-page");

    const page = await context.newPage();
    let searchFailed = false;
    try {
      throwIfAborted(signal);
      await this.options.browserPolicy.navigateWithRetry(
        async () => {
          await page.goto(searchUrl(request), { waitUntil: "domcontentloaded" });
        },
        signal,
      );
      let initialAssessment = await readPageAssessment(page, signal);
      if (initialAssessment.state === "empty") return;
      if (initialAssessment.state !== "content" && !initialAssessment.transientUnsupported) {
        throw pauseForPageState(initialAssessment.state);
      }
      const cards = page.locator(XIAOHONGSHU_CARD_SELECTOR);
      const seen = new Set<string>();
      let yielded = 0;
      let pending: VideoRecord[] = [];
      let initialPolls = 0;
      for (;;) {
        if (initialAssessment.state === "empty") return;
        if (initialAssessment.state !== "content" && !initialAssessment.transientUnsupported) {
          throw pauseForPageState(initialAssessment.state);
        }
        if (initialAssessment.state === "content") {
          pending = await this.collectNewRecords(cards, seen, limit, signal);
          if (pending.length > 0) break;
        }
        if (initialPolls >= this.initialPollAttempts) {
          if (initialAssessment.state === "unsupported") {
            throw new ConnectorPauseError("unsupported-page");
          }
          const diagnostic = await awaitAbortable(() => cards.count(), signal) === 0
            ? "xiaohongshu-search-card-selector-missing"
            : "xiaohongshu-search-no-valid-card";
          throw new XiaohongshuSelectorDriftError(diagnostic);
        }
        await awaitAbortable(() => this.pollForProgress(signal), signal);
        initialPolls += 1;
        initialAssessment = await readPageAssessment(page, signal);
      }

      for (const record of pending) {
        throwIfAborted(signal);
        this.options.browserPolicy.assertWithinLimit(yielded, limit);
        yielded += 1;
        yield record;
      }

      const scrollLimit = maxScrollAdvances(limit);
      const noProgressLimit = maxNoProgressAdvances(limit);
      let scrollAdvances = 0;
      let noProgressAdvances = 0;

      while (yielded < limit && scrollAdvances < scrollLimit) {
        await this.options.browserPolicy.waitBeforeNext(signal);
        throwIfAborted(signal);
        await awaitAbortable(
          () => page.evaluate(() => window.scrollBy({ top: window.innerHeight, behavior: "smooth" })),
          signal,
        );
        scrollAdvances += 1;

        pending = [];
        for (let attempt = 0; attempt < this.postAdvancePollAttempts; attempt += 1) {
          const nextState = await readPageState(page, signal);
          if (nextState === "empty") return;
          if (nextState !== "content") throw pauseForPageState(nextState);
          pending = await this.collectNewRecords(cards, seen, limit - yielded, signal);
          if (pending.length > 0) break;
          if (attempt + 1 < this.postAdvancePollAttempts) {
            await awaitAbortable(() => this.pollForProgress(signal), signal);
          }
        }

        if (pending.length === 0) {
          noProgressAdvances += 1;
          if (noProgressAdvances >= noProgressLimit) return;
          continue;
        }
        noProgressAdvances = 0;
        for (const record of pending) {
          throwIfAborted(signal);
          this.options.browserPolicy.assertWithinLimit(yielded, limit);
          yielded += 1;
          yield record;
        }
      }
    } catch (error) {
      searchFailed = true;
      throw error;
    } finally {
      try {
        await page.close();
      } catch (closeError) {
        if (!searchFailed) throw closeError;
      }
    }
  }

  private async collectNewRecords(
    cards: Locator,
    seen: Set<string>,
    remaining: number,
    signal: AbortSignal,
  ): Promise<VideoRecord[]> {
    const records: VideoRecord[] = [];
    const count = await awaitAbortable(() => cards.count(), signal);
    throwIfAborted(signal);
    for (let index = 0; index < count && records.length < remaining; index += 1) {
      throwIfAborted(signal);
      const card = cards.nth(index);
      if (!await awaitAbortable(() => card.isVisible(), signal)) continue;
      throwIfAborted(signal);
      let record: VideoRecord;
      try {
        const snapshot = await awaitAbortable(() => card.evaluate(snapshotXiaohongshuSearchCard), signal);
        if (classifyXiaohongshuContentType(snapshot.contentTypeMarker, snapshot.hasVideoEvidence) !== "video") {
          continue;
        }
        record = parseXiaohongshuSearchCard(snapshot, { now: this.now() });
      } catch (error) {
        if (error instanceof XiaohongshuCardParseError) {
          throw new XiaohongshuSelectorDriftError("xiaohongshu-search-card-invalid");
        }
        throw error;
      }
      const key = xiaohongshuVideoStableKey(record);
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(record);
    }
    return records;
  }
}
