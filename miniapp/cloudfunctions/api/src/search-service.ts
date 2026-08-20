import { createHmac } from "node:crypto";

import { parseCloudRequest, type CloudRequest } from "../../../shared/contracts.js";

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

export class SearchService {
  constructor(private readonly dependencies: SearchServiceDependencies) {}

  async search(userId: string, request: SearchVideosRequest) {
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

    try {
      const page = await this.dependencies.adapter.search({
        keyword: parsedRequest.keyword,
        page: parsedRequest.page,
        pageSize: SEARCH_PAGE_SIZE
      });

      await this.finishAndAudit({
        reservationId: reservation.id,
        reservationStartedAt: reservation.startedAt,
        userId,
        page: parsedRequest.page,
        keywordDigest,
        outcome: "succeeded",
        resultCount: page.items.length
      });

      return page;
    } catch (error) {
      await this.finishAndAudit({
        reservationId: reservation.id,
        reservationStartedAt: reservation.startedAt,
        userId,
        page: parsedRequest.page,
        keywordDigest,
        outcome: "failed",
        resultCount: 0
      });

      throw {
        code: "SERVICE_UNAVAILABLE",
        message: "Fixture search is temporarily unavailable",
        cause: error
      } satisfies { code: "SERVICE_UNAVAILABLE"; message: string; cause: unknown };
    }
  }

  private async finishAndAudit(input: {
    reservationId: string;
    reservationStartedAt: string;
    userId: string;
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
