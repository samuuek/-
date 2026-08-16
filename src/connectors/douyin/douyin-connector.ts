import type { Page } from "playwright";
import {
  BrowserPolicy,
  ConnectorPauseError,
} from "../../../electron/browser/browser-policy";
import type { SessionManager } from "../../../electron/browser/session-manager";
import { detectPageState, type PageState } from "../shared/page-state";
import type { PlatformConnector, SearchRequest } from "../platform-connector";
import type { VideoRecord } from "../../domain/video";
import {
  DouyinCardParseError,
  parseDouyinSearchCard,
  snapshotDouyinSearchCard,
} from "./douyin-parser";

const DOUYIN_SEARCH_ORIGIN = "https://www.douyin.com";
const DOUYIN_CARD_SELECTOR = [
  '[data-e2e="search-result-card"]',
  'article[data-e2e="search-card"]',
  'li[data-e2e="search-result"]',
].join(",");

type SessionManagerDependency = Pick<SessionManager, "getStatus" | "getContext">;
type BrowserPolicyDependency = Pick<BrowserPolicy, "assertWithinLimit" | "navigateWithRetry" | "waitBeforeNext">;

export interface DouyinConnectorOptions {
  sessionManager: SessionManagerDependency;
  browserPolicy: BrowserPolicyDependency;
  now?: () => Date;
}

export class DouyinSelectorDriftError extends ConnectorPauseError {
  readonly name = "ConnectorPauseError";

  constructor(readonly diagnostic: "douyin-search-card-selector-missing" | "douyin-search-card-invalid") {
    super("unsupported-page");
  }
}

function abortError(): Error {
  const error = new Error("Douyin search aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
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

function pauseForPageState(state: Exclude<PageState, "content" | "empty">): ConnectorPauseError {
  if (state === "logged-out") return new ConnectorPauseError("login-expired");
  if (state === "verification") return new ConnectorPauseError("verification-required");
  return new ConnectorPauseError("unsupported-page");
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

async function readPageState(page: Page, signal: AbortSignal): Promise<PageState> {
  throwIfAborted(signal);
  if (!isOfficialDouyinHttps(page.url())) return "unsupported";
  const [title, text] = await Promise.all([
    page.title(),
    page.locator("body").innerText(),
  ]);
  throwIfAborted(signal);
  return detectPageState({ url: page.url(), title, text });
}

export class DouyinConnector implements PlatformConnector {
  readonly platform = "douyin" as const;
  private readonly now: () => Date;

  constructor(private readonly options: DouyinConnectorOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async checkLogin(signal: AbortSignal): Promise<"authenticated" | "expired"> {
    throwIfAborted(signal);
    const status = await this.options.sessionManager.getStatus("douyin");
    throwIfAborted(signal);
    return status === "authenticated" ? "authenticated" : "expired";
  }

  async *search(request: SearchRequest, signal: AbortSignal): AsyncIterable<VideoRecord> {
    throwIfAborted(signal);
    const limit = request.filters.perPlatformLimit;
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError("Douyin result limit must be a non-negative safe integer");
    }
    if (limit === 0) return;

    const context = await this.options.sessionManager.getContext("douyin");
    throwIfAborted(signal);
    if (context === null) throw new ConnectorPauseError("login-expired");
    if (context.newPage === undefined) throw new ConnectorPauseError("unsupported-page");

    const page = await context.newPage();
    try {
      throwIfAborted(signal);
      await this.options.browserPolicy.navigateWithRetry(
        async () => {
          await page.goto(searchUrl(request), { waitUntil: "domcontentloaded" });
        },
        signal,
      );
      const state = await readPageState(page, signal);
      if (state === "empty") return;
      if (state !== "content") throw pauseForPageState(state);

      const cards = page.locator(DOUYIN_CARD_SELECTOR);
      let visited = 0;
      let yielded = 0;
      let priorCount = -1;

      while (yielded < limit) {
        throwIfAborted(signal);
        const count = await cards.count();
        throwIfAborted(signal);
        if (count === 0 && visited === 0) {
          throw new DouyinSelectorDriftError("douyin-search-card-selector-missing");
        }

        for (; visited < count && yielded < limit; visited += 1) {
          throwIfAborted(signal);
          const card = cards.nth(visited);
          if (!await card.isVisible()) continue;
          throwIfAborted(signal);
          let record: VideoRecord;
          try {
            const snapshot = await card.evaluate(snapshotDouyinSearchCard);
            record = parseDouyinSearchCard(snapshot, { now: this.now() });
          } catch (error) {
            if (error instanceof DouyinCardParseError) {
              throw new DouyinSelectorDriftError("douyin-search-card-invalid");
            }
            throw error;
          }
          this.options.browserPolicy.assertWithinLimit(yielded, limit);
          yielded += 1;
          yield record;
        }

        if (yielded >= limit || count === priorCount) return;
        priorCount = count;
        await this.options.browserPolicy.waitBeforeNext(signal);
        throwIfAborted(signal);
        await page.evaluate(() => window.scrollBy({ top: window.innerHeight, behavior: "smooth" }));
      }
    } finally {
      await page.close();
    }
  }
}
