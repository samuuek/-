import type { Locator, Page } from "playwright";

import { BrowserPolicy, ConnectorPauseError } from "../../../electron/browser/browser-policy";
import type { SessionManager } from "../../../electron/browser/session-manager";
import type { TrendingRequest } from "../../domain/trending";
import type { VideoRecord } from "../../domain/video";
import { videoStableKey } from "../../domain/video";
import type { TrendingConnector } from "../trending-connector";
import {
  awaitConnectorAbortable as awaitAbortable,
  closeConnectorPage,
  openConnectorPage,
  throwIfConnectorAborted as throwIfAborted,
} from "../shared/page-lifecycle";
import { detectPageState, hasExplicitUnsupportedPageSignal } from "../shared/page-state";
import {
  classifyXiaohongshuContentType,
  parseXiaohongshuSearchCard,
  snapshotXiaohongshuSearchCard,
  XiaohongshuCardParseError,
  type XiaohongshuParserOptions,
} from "./xiaohongshu-parser";

const DISCOVERY_URL = "https://www.xiaohongshu.com/explore";
const CARD_SELECTOR = [
  '[data-testid="hot-note-item"]',
  '[data-testid="note-item"]',
  'div.feeds-container > section.note-item',
].join(",");
const DEFAULT_POLL_MS = 250;
const MAX_POLL_ATTEMPTS = 20;
const MAX_SCROLL_ADVANCES = 20;
const MAX_NO_PROGRESS_ADVANCES = 5;

type SessionDependency = Pick<SessionManager, "getContext" | "retainRecoveryPage" | "claimRecoveryPage">;
type PolicyDependency = Pick<BrowserPolicy, "assertWithinLimit" | "navigateWithRetry" | "waitBeforeNext">;

export interface XiaohongshuTrendingConnectorOptions {
  sessionManager: SessionDependency;
  browserPolicy: PolicyDependency;
  now?: () => Date;
  pollForProgress?: (signal: AbortSignal) => Promise<void>;
  initialPollAttempts?: number;
  postAdvancePollAttempts?: number;
}

export function parseXiaohongshuTrendingCard(input: Element, options: XiaohongshuParserOptions = {}): VideoRecord {
  return parseXiaohongshuSearchCard(input, options);
}

function boundedAttempts(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value > 0
    ? Math.min(value, MAX_POLL_ATTEMPTS)
    : fallback;
}

function poll(signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(handle);
      reject(Object.assign(new Error("Xiaohongshu trending discovery aborted"), { name: "AbortError" }));
    };
    const handle = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, DEFAULT_POLL_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function officialPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:"
      && (parsed.hostname === "xiaohongshu.com" || parsed.hostname.endsWith(".xiaohongshu.com"));
  } catch {
    return false;
  }
}

function isDiscoveryRoute(url: string): boolean {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, "") || "/";
    return officialPage(url) && path === "/explore";
  } catch {
    return false;
  }
}

function sanitizedPageUrl(url: string): string | null {
  try {
    if (!officialPage(url)) return null;
    const parsed = new URL(url);
    return new URL(parsed.pathname, "https://www.xiaohongshu.com").toString().replace(/\/$/, parsed.pathname === "/" ? "/" : "");
  } catch {
    return null;
  }
}

async function visibleState(page: Page, signal: AbortSignal): Promise<"content" | "transient" | "empty" | "logged-out" | "verification" | "unsupported"> {
  if (!officialPage(page.url())) return "unsupported";
  const [title, text] = await Promise.all([
    awaitAbortable(() => page.title(), signal),
    awaitAbortable(() => page.locator("body").innerText(), signal),
  ]);
  const shared = detectPageState({ url: page.url(), title, text });
  if (shared === "verification" || shared === "logged-out" || shared === "empty") return shared;
  if (hasExplicitUnsupportedPageSignal({ title, text })) return "unsupported";
  if (!isDiscoveryRoute(page.url())) return "unsupported";
  if (/(?:热门|发现|推荐)/u.test(`${title} ${text}`) && /(?:视频|笔记|作者|点赞)/u.test(text)) return "content";
  return "transient";
}

function insideWindow(record: VideoRecord, request: TrendingRequest, reference: Date): boolean {
  if (record.publishedAt === null) return false;
  const publishedAt = Date.parse(record.publishedAt);
  if (!Number.isFinite(publishedAt)) return false;
  if (request.window === "custom") {
    const startAt = Date.parse(request.startAt ?? "");
    const endAt = Date.parse(request.endAt ?? "");
    return Number.isFinite(startAt) && Number.isFinite(endAt)
      && publishedAt >= startAt && publishedAt <= endAt;
  }
  const hours = request.window === "24h" ? 24 : request.window === "7d" ? 7 * 24 : 30 * 24;
  const endAt = reference.getTime();
  return publishedAt >= endAt - hours * 3_600_000 && publishedAt <= endAt;
}

interface CollectionResult {
  records: VideoRecord[];
  sawTraversableCard: boolean;
  progressed: boolean;
}

function pause(state: "logged-out" | "verification" | "unsupported", pageUrl: string): ConnectorPauseError {
  const reason = state === "logged-out"
    ? "login-expired"
    : state === "verification"
      ? "verification-required"
      : "unsupported-page";
  return new ConnectorPauseError(reason, {
    platform: "xiaohongshu",
    diagnostic: `xiaohongshu-${reason}`,
    pageUrl: sanitizedPageUrl(pageUrl),
  });
}

export class XiaohongshuTrendingConnector implements TrendingConnector {
  readonly platform = "xiaohongshu" as const;
  readonly version = "xiaohongshu-visible-trending-v1";
  private readonly now: () => Date;
  private readonly pollForProgress: (signal: AbortSignal) => Promise<void>;
  private readonly initialPollAttempts: number;
  private readonly postAdvancePollAttempts: number;

  constructor(private readonly options: XiaohongshuTrendingConnectorOptions) {
    this.now = options.now ?? (() => new Date());
    this.pollForProgress = options.pollForProgress ?? poll;
    this.initialPollAttempts = boundedAttempts(options.initialPollAttempts, 20);
    this.postAdvancePollAttempts = boundedAttempts(options.postAdvancePollAttempts, 12);
  }

  async *discover(request: TrendingRequest, signal: AbortSignal): AsyncIterable<VideoRecord> {
    throwIfAborted(signal);
    if (![5, 10, 20].includes(request.limit)) throw new RangeError("Xiaohongshu trending limit must be 5, 10, or 20");
    const context = await awaitAbortable(() => this.options.sessionManager.getContext("xiaohongshu"), signal);
    if (context === null) throw new ConnectorPauseError("login-expired", {
      platform: "xiaohongshu", diagnostic: "xiaohongshu-login-expired", pageUrl: null,
    });
    if (context.newPage === undefined) throw pause("unsupported", DISCOVERY_URL);

    const reference = this.now();
    let page: Page | null = null;
    let failed = false;
    try {
      const retained = await awaitAbortable(() => this.options.sessionManager.claimRecoveryPage("xiaohongshu", {
        owner: "trending", expectedRoute: "trending",
      }), signal);
      page = retained as Page | null;
      if (page === null) page = await openConnectorPage(() => context.newPage!(), signal);
      if (retained === null) {
        await this.options.browserPolicy.navigateWithRetry(
          async () => { await page!.goto(DISCOVERY_URL, { waitUntil: "domcontentloaded" }); },
          signal,
        );
      }
      const cards = page.locator(CARD_SELECTOR);
      const seen = new Set<string>();
      let yielded = 0;
      let initialPolls = 0;

      while (true) {
        const state = await visibleState(page, signal);
        if (state === "empty") return;
        if (state === "logged-out" || state === "verification" || state === "unsupported") throw pause(state, page.url());
        const collection = state === "content"
          ? await this.collect(cards, seen, request.limit - yielded, request, reference, signal)
          : { records: [], sawTraversableCard: false, progressed: false };
        if (collection.sawTraversableCard) {
          for (const record of collection.records) {
            throwIfAborted(signal);
            this.options.browserPolicy.assertWithinLimit(yielded, request.limit);
            yielded += 1;
            yield record;
          }
          break;
        }
        if (initialPolls >= this.initialPollAttempts) throw pause("unsupported", page.url());
        await awaitAbortable(() => this.pollForProgress(signal), signal);
        initialPolls += 1;
      }

      let advances = 0;
      let noProgress = 0;
      const noProgressLimit = Math.min(MAX_NO_PROGRESS_ADVANCES, Math.max(2, Math.ceil(request.limit / 5)));
      while (yielded < request.limit && advances < MAX_SCROLL_ADVANCES) {
        await this.options.browserPolicy.waitBeforeNext(signal);
        await awaitAbortable(() => page!.evaluate(() => window.scrollBy({ top: window.innerHeight, behavior: "smooth" })), signal);
        advances += 1;
        let collection: CollectionResult = { records: [], sawTraversableCard: false, progressed: false };
        for (let attempt = 0; attempt < this.postAdvancePollAttempts; attempt += 1) {
          const state = await visibleState(page, signal);
          if (state === "empty") return;
          if (state === "logged-out" || state === "verification" || state === "unsupported") throw pause(state, page.url());
          if (state === "content") {
            collection = await this.collect(cards, seen, request.limit - yielded, request, reference, signal);
          }
          if (collection.records.length > 0) break;
          if (attempt + 1 < this.postAdvancePollAttempts) await awaitAbortable(() => this.pollForProgress(signal), signal);
        }
        if (collection.records.length === 0) {
          noProgress = collection.progressed ? 0 : noProgress + 1;
          if (noProgress >= noProgressLimit) return;
          continue;
        }
        noProgress = 0;
        for (const record of collection.records) {
          throwIfAborted(signal);
          this.options.browserPolicy.assertWithinLimit(yielded, request.limit);
          yielded += 1;
          yield record;
        }
      }
    } catch (error) {
      failed = true;
      if (page !== null && error instanceof ConnectorPauseError
        && (error.reason === "login-expired" || error.reason === "verification-required")) {
        try {
          await this.options.sessionManager.retainRecoveryPage("xiaohongshu", page, {
            owner: "trending", expectedRoute: "trending",
          });
          page = null;
        } catch {
          // Keep the typed pause authoritative; final cleanup remains bounded.
        }
      }
      throw error;
    } finally {
      try {
        if (page !== null) await closeConnectorPage(page);
      } catch (closeError) {
        if (!failed) throw closeError;
      }
    }
  }

  private async collect(
    cards: Locator,
    seen: Set<string>,
    remaining: number,
    request: TrendingRequest,
    reference: Date,
    signal: AbortSignal,
  ): Promise<CollectionResult> {
    const records: VideoRecord[] = [];
    let sawTraversableCard = false;
    let progressed = false;
    const count = await awaitAbortable(() => cards.count(), signal);
    for (let index = 0; index < count && records.length < remaining; index += 1) {
      const card = cards.nth(index);
      if (!await awaitAbortable(() => card.isVisible(), signal)) continue;
      const snapshot = await awaitAbortable(() => card.evaluate(snapshotXiaohongshuSearchCard), signal);
      const contentType = classifyXiaohongshuContentType(snapshot.contentTypeMarker, snapshot.hasVideoEvidence);
      if (contentType === null) continue;
      let record: VideoRecord;
      try {
        record = parseXiaohongshuSearchCard(snapshot, { now: reference });
      } catch (error) {
        if (error instanceof XiaohongshuCardParseError) {
          throw new ConnectorPauseError("unsupported-page", {
            platform: "xiaohongshu", diagnostic: "xiaohongshu-search-card-invalid", pageUrl: null,
          });
        }
        throw error;
      }
      const key = videoStableKey(record);
      if (seen.has(key)) continue;
      seen.add(key);
      sawTraversableCard = true;
      progressed = true;
      if (contentType !== "video") continue;
      if (!insideWindow(record, request, reference)) continue;
      records.push(record);
    }
    return { records, sawTraversableCard, progressed };
  }
}
