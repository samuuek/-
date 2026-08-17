import type { Locator, Page } from "playwright";
import {
  BrowserPolicy,
  ConnectorPauseError,
} from "../../../electron/browser/browser-policy";
import type { SessionManager } from "../../../electron/browser/session-manager";
import type { VideoRecord } from "../../domain/video";
import type { PlatformConnector, PlatformSearchCursor, SearchRequest } from "../platform-connector";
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

type SessionManagerDependency = Pick<
  SessionManager,
  "getStatus" | "getContext" | "retainRecoveryPage" | "claimRecoveryPage"
>;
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
    | "xiaohongshu-search-no-valid-card", pageUrl: string | null = null) {
    super("unsupported-page", { platform: "xiaohongshu", diagnostic, pageUrl });
  }
}

function abortError(): Error {
  const error = new Error("Xiaohongshu search aborted");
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

function sanitizedRecoveryPageUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (!isOfficialXiaohongshuHttps(value)) return null;
    return new URL(parsed.pathname, XIAOHONGSHU_SEARCH_ORIGIN).toString()
      .replace(/\/$/, parsed.pathname === "/" ? "/" : "");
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
    platform: "xiaohongshu",
    diagnostic: `xiaohongshu-${reason}`,
    pageUrl: sanitizedRecoveryPageUrl(pageUrl),
  });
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

interface XiaohongshuCardCollection {
  records: VideoRecord[];
  sawInvalidCard: boolean;
  sawTraversableCard: boolean;
  replayAdvanced: boolean;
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
    const status = await awaitAbortable(() => this.options.sessionManager.getStatus("xiaohongshu"), signal);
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
      throw new RangeError("Xiaohongshu result limit must be a non-negative safe integer");
    }
    if (
      cursor !== undefined
      && (
        cursor.platform !== "xiaohongshu"
        || !Number.isSafeInteger(cursor.uniqueScanned)
        || !Number.isSafeInteger(cursor.uniqueMatched)
        || cursor.uniqueScanned < 0
        || cursor.uniqueMatched < 0
        || cursor.uniqueMatched > cursor.uniqueScanned
        || cursor.seenKeys.length !== cursor.uniqueScanned
      )
    ) throw new RangeError("Xiaohongshu resume cursor is invalid");
    const remainingLimit = Math.max(0, limit - (cursor?.uniqueScanned ?? 0));
    if (remainingLimit === 0) return;

    const context = await awaitAbortable(() => this.options.sessionManager.getContext("xiaohongshu"), signal);
    throwIfAborted(signal);
    if (context === null) throw new ConnectorPauseError("login-expired");
    if (context.newPage === undefined) throw new ConnectorPauseError("unsupported-page");

    let page: Page | null = null;
    let searchFailed = false;
    try {
      const retainedPage = cursor?.platform === "xiaohongshu"
        ? await awaitAbortable(() => this.options.sessionManager.claimRecoveryPage("xiaohongshu"), signal)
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
      const cards = page.locator(XIAOHONGSHU_CARD_SELECTOR);
      const seen = new Set<string>(cursor?.seenKeys ?? []);
      const replayEncountered = new Set<string>();
      let yielded = 0;
      let pending: XiaohongshuCardCollection = {
        records: [],
        sawInvalidCard: false,
        sawTraversableCard: false,
        replayAdvanced: false,
      };
      let initialPolls = 0;
      let sawInvalidInitialCard = false;
      for (;;) {
        if (initialAssessment.state === "empty") return;
        if (initialAssessment.state !== "content" && !initialAssessment.transientUnsupported) {
          throw pauseForPageState(initialAssessment.state, page.url());
        }
        if (initialAssessment.state === "content") {
          pending = await this.collectNewRecords(cards, seen, replayEncountered, remainingLimit, signal);
          sawInvalidInitialCard ||= pending.sawInvalidCard;
          if (pending.sawTraversableCard) break;
        }
        if (initialPolls >= this.initialPollAttempts) {
          if (initialAssessment.state === "unsupported") {
            throw pauseForPageState("unsupported", page.url());
          }
          const diagnostic = await awaitAbortable(() => cards.count(), signal) === 0 && !sawInvalidInitialCard
            ? "xiaohongshu-search-card-selector-missing"
            : "xiaohongshu-search-no-valid-card";
          throw new XiaohongshuSelectorDriftError(diagnostic, sanitizedRecoveryPageUrl(page.url()));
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

        pending = { records: [], sawInvalidCard: false, sawTraversableCard: false, replayAdvanced: false };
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
          await this.options.sessionManager.retainRecoveryPage("xiaohongshu", page);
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
  ): Promise<XiaohongshuCardCollection> {
    const records: VideoRecord[] = [];
    let sawInvalidCard = false;
    let sawTraversableCard = false;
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
        const snapshot = await awaitAbortable(() => card.evaluate(snapshotXiaohongshuSearchCard), signal);
        const contentType = classifyXiaohongshuContentType(snapshot.contentTypeMarker, snapshot.hasVideoEvidence);
        if (contentType === null) continue;
        record = parseXiaohongshuSearchCard(snapshot, { now: this.now() });
        if (contentType !== "video") {
          sawTraversableCard = true;
          const traversalKey = xiaohongshuVideoStableKey(record);
          if (!replayEncountered.has(traversalKey)) {
            replayEncountered.add(traversalKey);
            replayAdvanced = true;
          }
          continue;
        }
      } catch (error) {
        if (error instanceof XiaohongshuCardParseError) {
          sawInvalidCard = true;
          continue;
        }
        throw error;
      }
      const key = xiaohongshuVideoStableKey(record);
      sawTraversableCard = true;
      if (!replayEncountered.has(key)) {
        replayEncountered.add(key);
        replayAdvanced = true;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(record);
    }
    return { records, sawInvalidCard, sawTraversableCard, replayAdvanced };
  }
}
