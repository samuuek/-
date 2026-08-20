import type { HashedUserId } from "./identity.js";
import type { Favorite } from "../../../shared/domain.js";

export type AccessRequestState = "pending";

export type AccessRequestRecord = {
  userId: HashedUserId;
  requestCode: string;
  state: AccessRequestState;
};

export type SearchReservation = {
  id: string;
  userId: HashedUserId;
  startedAt: string;
};

export type SearchReservationOutcome = "succeeded" | "failed";

export type FinishedSearchReservation = SearchReservation & {
  finishedAt: string;
  outcome: SearchReservationOutcome;
  resultCount: number;
  durationMs: number;
  dataMode: "fixture";
};

export type SearchEventStatus = SearchReservationOutcome;

export type SearchEventRecord = {
  userId: HashedUserId;
  keywordDigest: string;
  page: number;
  status: SearchEventStatus;
  resultCount: number;
  durationMs: number;
  dataMode: "fixture";
  createdAt: string;
};

export type RuntimeServiceConfig = {
  dataMode: "fixture";
  apiVersion: "v1";
  searchEnabled: boolean;
};

export type SecurityLogRecord = {
  event: "request_completed" | "request_rejected" | "internal_failure";
  code?: "ACCESS_DENIED" | "INVALID_REQUEST" | "NOT_FOUND" | "RATE_LIMITED" | "SERVICE_UNAVAILABLE";
  count?: number;
  durationMs?: number;
  createdAt: Date;
};

export type FavoriteRecord = Favorite & {
  userId: HashedUserId;
};

export interface AllowedUserRepository {
  has(userId: HashedUserId): Promise<boolean>;
}

export interface AccessRequestRepository {
  findByUserId(userId: HashedUserId): Promise<AccessRequestRecord | null>;
  createPending(input: AccessRequestRecord): Promise<AccessRequestRecord>;
}

export interface SearchEventRepository {
  save(input: SearchEventRecord): Promise<SearchEventRecord>;
  clearByUserId(userId: HashedUserId): Promise<void>;
}

export interface ServiceConfigRepository {
  getRuntime(): Promise<RuntimeServiceConfig>;
}

export interface SecurityLogRepository {
  save(input: SecurityLogRecord): Promise<void>;
}

export interface SearchRateLimitRepository {
  tryStart(input: { userId: HashedUserId }): Promise<SearchReservation | null>;
  finish(input: {
    reservationId: string;
    outcome: SearchReservationOutcome;
    resultCount: number;
    durationMs: number;
    dataMode: "fixture";
  }): Promise<FinishedSearchReservation>;
}

export interface FavoritesRepository {
  insertOrGet(input: FavoriteRecord): Promise<FavoriteRecord>;
  listPageByUserId(input: { userId: HashedUserId; skip: number; limit: 11 }): Promise<FavoriteRecord[]>;
  removeByUserIdAndVideo(input: {
    userId: HashedUserId;
    platform: Favorite["platform"];
    contentId: Favorite["contentId"];
  }): Promise<void>;
  clearByUserId(userId: HashedUserId): Promise<void>;
}
