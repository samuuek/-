import { createHmac } from "node:crypto";

import { parseCloudRequest, type CloudRequest } from "../../../shared/contracts.js";

import type { HashedUserId } from "./identity.js";
import type { SearchEventRepository, SearchRateLimitRepository, SearchReservationOutcome } from "./repositories.js";
import { normalizeSearchText, SEARCH_PAGE_SIZE, type SearchAdapter } from "./search-adapter.js";

type Clock = {
  now(): Date;
};

type SearchVideosRequest = Extract<CloudRequest, { operation: "search/videos" }>["payload"];

type SearchServiceDependencies = {
  adapter: SearchAdapter;
  events: SearchEventRepository;
  rateLimits: SearchRateLimitRepository;
  keywordPepper: string;
  clock: Clock;
};

const SERVICE_UNAVAILABLE_ERROR = {
  code: "SERVICE_UNAVAILABLE",
  message: "Fixture search is temporarily unavailable"
} as const;

export class SearchService {
  constructor(private readonly dependencies: SearchServiceDependencies) {}

  async search(userId: HashedUserId, request: SearchVideosRequest) {
    const keywordPepper = this.dependencies.keywordPepper.trim();
    if (keywordPepper.length === 0) {
      throw new Error("SEARCH_KEYWORD_PEPPER must be set");
    }

    const parsedRequest = parseSearchVideosRequest(request);
    const keywordDigest = createHmac("sha256", keywordPepper)
      .update(normalizeSearchText(parsedRequest.keyword), "utf8")
      .digest("hex");
    const reservation = await this.dependencies.rateLimits.tryStart({ userId });

    if (!reservation) {
      throw {
        code: "RATE_LIMITED",
        message: "Search rate limit exceeded"
      } satisfies { code: "RATE_LIMITED"; message: string };
    }

    let outcome: SearchReservationOutcome = "failed";
    let resultCount = 0;
    let page: Awaited<ReturnType<SearchAdapter["search"]>> | null = null;

    try {
      page = await this.dependencies.adapter.search({
        keyword: parsedRequest.keyword,
        page: parsedRequest.page,
        pageSize: SEARCH_PAGE_SIZE
      });
      outcome = "succeeded";
      resultCount = page.items.length;
    } catch {
      outcome = "failed";
      resultCount = 0;
    }

    try {
      await this.finishAndAudit({
        reservationId: reservation.id,
        reservationStartedAt: reservation.startedAt,
        userId,
        page: parsedRequest.page,
        keywordDigest,
        outcome,
        resultCount
      });
    } catch {
      throw SERVICE_UNAVAILABLE_ERROR;
    }

    if (page) {
      return page;
    }

    throw SERVICE_UNAVAILABLE_ERROR;
  }

  private async finishAndAudit(input: {
    reservationId: string;
    reservationStartedAt: string;
    userId: HashedUserId;
    page: number;
    keywordDigest: string;
    outcome: SearchReservationOutcome;
    resultCount: number;
  }) {
    const durationMs = this.dependencies.clock.now().getTime() - Date.parse(input.reservationStartedAt);

    await this.dependencies.rateLimits.finish({
      reservationId: input.reservationId,
      outcome: input.outcome,
      resultCount: input.resultCount,
      durationMs,
      dataMode: "fixture"
    });

    await this.dependencies.events.save({
      userId: input.userId,
      keywordDigest: input.keywordDigest,
      page: input.page,
      status: input.outcome,
      resultCount: input.resultCount,
      durationMs,
      dataMode: "fixture",
      createdAt: this.dependencies.clock.now().toISOString()
    });
  }
}

function parseSearchVideosRequest(input: SearchVideosRequest) {
  const parsed = parseCloudRequest({
    operation: "search/videos",
    payload: input
  });

  if (parsed.operation !== "search/videos") {
    throw new Error("Expected a search/videos request");
  }

  return parsed.payload;
}
