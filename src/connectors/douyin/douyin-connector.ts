import type { Locator, Page } from "playwright";
import {
  BrowserPolicy,
  ConnectorPauseError,
} from "../../../electron/browser/browser-policy";
import type { SessionManager } from "../../../electron/browser/session-manager";
import {
  awaitConnectorAbortable as awaitAbortable,
  closeConnectorPage,
  openConnectorPage,
  throwIfConnectorAborted as throwIfAborted,
} from "../shared/page-lifecycle";
import {
  detectPageState,
  hasExplicitUnsupportedPageSignal,
  type PageState,
} from "../shared/page-state";
import type { PlatformConnector, PlatformSearchCursor, SearchRequest } from "../platform-connector";
import type { VideoRecord } from "../../domain/video";
import {
  DouyinCardParseError,
  parseDouyinSearchCard,
  snapshotDouyinSearchCard,
} from "./douyin-parser";

const DOUYIN_SEARCH_ORIGIN = "https://www.douyin.com";
const DEFAULT_PROGRESS_POLL_INTERVAL_MS = 250;
const DEFAULT_INITIAL_POLL_ATTEMPTS = 20;
const DEFAULT_POST_ADVANCE_POLL_ATTEMPTS = 12;
const MAX_PROGRESS_POLL_ATTEMPTS = 20;
const HARD_MAX_SCROLL_ADVANCES = 20;
const HARD_MAX_NO_PROGRESS_ADVANCES = 5;
const DOUYIN_CARD_SELECTOR = [
  '[data-e2e="search-result-card"]',
  'article[data-e2e="search-card"]',
  'li[data-e2e="search-result"]',
].join(",");

type SessionManagerDependency = Pick<
  SessionManager,
  "getStatus" | "getContext" | "retainRecoveryPage" | "claimRecoveryPage"
>;
type BrowserPolicyDependency = Pick<BrowserPolicy, "assertWithinLimit" | "navigateWithRetry" | "waitBeforeNext">;

export interface DouyinConnectorOptions {
  sessionManager: SessionManagerDependency;
  browserPolicy: BrowserPolicyDependency;
  now?: () => Date;
  pollForProgress?: (signal: AbortSignal) => Promise<void>;
  initialPollAttempts?: number;
  postAdvancePollAttempts?: number;
}

export class DouyinSelectorDriftError extends ConnectorPauseError {
  readonly name = "ConnectorPauseError";

  constructor(readonly diagnostic:
    | "douyin-search-card-selector-missing"
    | "douyin-search-card-invalid"
    | "douyin-search-no-valid-card", pageUrl: string | null = null) {
    super("unsupported-page", { platform: "douyin", diagnostic, pageUrl });
  }
}

function abortError(): Error {
  const error = new Error("Douyin search aborted");
  error.name = "AbortError";
  return error;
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

export function douyinVideoStableKey(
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
  return `${DOUYIN_SEARCH_ORIGIN}/search/${encodeURIComponent(terms)}`;
}

function sanitizedRecoveryPageUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (!isOfficialDouyinHttps(value)) return null;
    const pathname = parsed.pathname.startsWith("/search") ? "/search" : parsed.pathname;
    return new URL(pathname, DOUYIN_SEARCH_ORIGIN).toString().replace(/\/$/, pathname === "/" ? "/" : "");
  } catch {
    return null;
  }
}

function pauseForPageState(
  state: Exclude<PageState, "content" | "empty">,
  pageUrl: string,
): ConnectorPauseError {
  const reason = state === "logged-out"
    ? "login-expired"
    : state === "verification"
      ? "verification-required"
      : "unsupported-page";
  return new ConnectorPauseError(reason, {
    platform: "douyin",
    diagnostic: `douyin-${reason}`,
    pageUrl: sanitizedRecoveryPageUrl(pageUrl),
  });
}

function isOfficialDouyinHttps(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:" && (hostname === "douyin.com" || hostname.endsWith(".douyin.com"));
  } catch {
    return false;
  }
}

interface PageAssessment {
  state: PageState;
  transientUnsupported: boolean;
}

interface DouyinCardCollection {
  records: VideoRecord[];
  sawValidCard: boolean;
  replayAdvanced: boolean;
}

async function readPageAssessment(page: Page, signal: AbortSignal): Promise<PageAssessment> {
  throwIfAborted(signal);
  if (!isOfficialDouyinHttps(page.url())) return { state: "unsupported", transientUnsupported: false };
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

export class DouyinConnector implements PlatformConnector {
  readonly platform = "douyin" as const;
  private readonly now: () => Date;
  private readonly pollForProgress: (signal: AbortSignal) => Promise<void>;
  private readonly initialPollAttempts: number;
  private readonly postAdvancePollAttempts: number;

  constructor(private readonly options: DouyinConnectorOptions) {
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
    const status = await awaitAbortable(() => this.options.sessionManager.getStatus("douyin"), signal);
    throwIfAborted(signal);
    return status === "authenticated" ? "authenticated" : "expired";
  }

  async *search(
    request: SearchRequest,
    signal: AbortSignal,
    cursor?: PlatformSearchCursor,
  ): AsyncIterable<VideoRecord> {
    throwIfAborted(signal);
    const limit = request.filters.perPlatformLimit;
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError("Douyin result limit must be a non-negative safe integer");
    }
    if (
      cursor !== undefined
      && (
        cursor.platform !== "douyin"
        || !Number.isSafeInteger(cursor.uniqueScanned)
        || !Number.isSafeInteger(cursor.uniqueMatched)
        || cursor.uniqueScanned < 0
        || cursor.uniqueMatched < 0
        || cursor.uniqueMatched > cursor.uniqueScanned
        || cursor.seenKeys.length !== cursor.uniqueScanned
      )
    ) throw new RangeError("Douyin resume cursor is invalid");
    const remainingLimit = Math.max(0, limit - (cursor?.uniqueScanned ?? 0));
    if (remainingLimit === 0) return;

    const context = await awaitAbortable(() => this.options.sessionManager.getContext("douyin"), signal);
    throwIfAborted(signal);
    if (context === null) throw new ConnectorPauseError("login-expired");
    if (context.newPage === undefined) throw new ConnectorPauseError("unsupported-page");

    let page: Page | null = null;
    let searchFailed = false;
    try {
      const retainedPage = cursor?.platform === "douyin"
        ? await awaitAbortable(() => this.options.sessionManager.claimRecoveryPage("douyin"), signal)
        : null;
      page = retainedPage as Page | null;
      if (page === null) page = await openConnectorPage(() => context.newPage!(), signal);
      throwIfAborted(signal);
      if (retainedPage === null) {
        await this.options.browserPolicy.navigateWithRetry(
          async () => {
            await page!.goto(searchUrl(request), { waitUntil: "domcontentloaded" });
          },
          signal,
        );
      }
      let initialAssessment = await readPageAssessment(page, signal);
      if (initialAssessment.state === "empty") return;
      if (initialAssessment.state !== "content" && !initialAssessment.transientUnsupported) {
        throw pauseForPageState(initialAssessment.state, page.url());
      }
      const cards = page.locator(DOUYIN_CARD_SELECTOR);
      const seen = new Set<string>(cursor?.seenKeys ?? []);
      const replayEncountered = new Set<string>();
      let yielded = 0;
      let pending: DouyinCardCollection = { records: [], sawValidCard: false, replayAdvanced: false };
      let initialPolls = 0;
      for (;;) {
        if (initialAssessment.state === "empty") return;
        if (initialAssessment.state !== "content" && !initialAssessment.transientUnsupported) {
          throw pauseForPageState(initialAssessment.state, page.url());
        }
        if (initialAssessment.state === "content") {
          pending = await this.collectNewRecords(cards, seen, replayEncountered, remainingLimit, signal);
          if (pending.sawValidCard) break;
        }
        if (initialPolls >= this.initialPollAttempts) {
          if (initialAssessment.state === "unsupported") {
            throw pauseForPageState("unsupported", page.url());
          }
          const diagnostic = await awaitAbortable(() => cards.count(), signal) === 0
            ? "douyin-search-card-selector-missing"
            : "douyin-search-no-valid-card";
          throw new DouyinSelectorDriftError(diagnostic, sanitizedRecoveryPageUrl(page.url()));
        }
        await awaitAbortable(() => this.pollForProgress(signal), signal);
        initialPolls += 1;
        initialAssessment = await readPageAssessment(page, signal);
      }

      for (const record of pending.records) {
        throwIfAborted(signal);
        this.options.browserPolicy.assertWithinLimit(yielded, remainingLimit);
        yielded += 1;
        yield record;
      }

      const scrollLimit = maxScrollAdvances(cursor === undefined ? remainingLimit : limit);
      const noProgressLimit = maxNoProgressAdvances(remainingLimit);
      let scrollAdvances = 0;
      let noProgressAdvances = 0;

      while (yielded < remainingLimit && scrollAdvances < scrollLimit) {
        await this.options.browserPolicy.waitBeforeNext(signal);
        throwIfAborted(signal);
        await awaitAbortable(
          () => page!.evaluate(() => window.scrollBy({ top: window.innerHeight, behavior: "smooth" })),
          signal,
        );
        scrollAdvances += 1;

        pending = { records: [], sawValidCard: false, replayAdvanced: false };
        let replayAdvanced = false;
        for (let attempt = 0; attempt < this.postAdvancePollAttempts; attempt += 1) {
          const nextState = await readPageState(page, signal);
          if (nextState === "empty") return;
          if (nextState !== "content") throw pauseForPageState(nextState, page.url());
          pending = await this.collectNewRecords(
            cards,
            seen,
            replayEncountered,
            remainingLimit - yielded,
            signal,
          );
          replayAdvanced ||= pending.replayAdvanced;
          if (pending.records.length > 0) break;
          if (attempt + 1 < this.postAdvancePollAttempts) {
            await awaitAbortable(() => this.pollForProgress(signal), signal);
          }
        }

        if (pending.records.length === 0) {
          noProgressAdvances = replayAdvanced ? 0 : noProgressAdvances + 1;
          if (noProgressAdvances >= noProgressLimit) return;
          continue;
        }
        noProgressAdvances = 0;
        for (const record of pending.records) {
          throwIfAborted(signal);
          this.options.browserPolicy.assertWithinLimit(yielded, remainingLimit);
          yielded += 1;
          yield record;
        }
      }
    } catch (error) {
      searchFailed = true;
      if (
        page !== null
        && error instanceof ConnectorPauseError
        && (error.reason === "login-expired" || error.reason === "verification-required")
      ) {
        try {
          await this.options.sessionManager.retainRecoveryPage("douyin", page);
          page = null;
        } catch {
          // The primary typed pause remains authoritative; finally performs bounded cleanup.
        }
      }
      throw error;
    } finally {
      try {
        if (page !== null) await closeConnectorPage(page);
      } catch (closeError) {
        if (!searchFailed) throw closeError;
      }
    }
  }

  private async collectNewRecords(
    cards: Locator,
    seen: Set<string>,
    replayEncountered: Set<string>,
    remaining: number,
    signal: AbortSignal,
  ): Promise<DouyinCardCollection> {
    const records: VideoRecord[] = [];
    let sawValidCard = false;
    let replayAdvanced = false;
    const count = await awaitAbortable(() => cards.count(), signal);
    throwIfAborted(signal);
    for (let index = 0; index < count && records.length < remaining; index += 1) {
      throwIfAborted(signal);
      const card = cards.nth(index);
      if (!await awaitAbortable(() => card.isVisible(), signal)) continue;
      throwIfAborted(signal);
      let record: VideoRecord;
      try {
        const snapshot = await awaitAbortable(() => card.evaluate(snapshotDouyinSearchCard), signal);
        record = parseDouyinSearchCard(snapshot, { now: this.now() });
      } catch (error) {
        if (error instanceof DouyinCardParseError) {
          throw new DouyinSelectorDriftError("douyin-search-card-invalid");
        }
        throw error;
      }
      const key = douyinVideoStableKey(record);
      sawValidCard = true;
      if (!replayEncountered.has(key)) {
        replayEncountered.add(key);
        replayAdvanced = true;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(record);
    }
    return { records, sawValidCard, replayAdvanced };
  }
}
