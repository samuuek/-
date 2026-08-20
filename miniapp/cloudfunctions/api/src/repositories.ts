export type AccessRequestState = "pending";

export type AccessRequestRecord = {
  userId: string;
  requestCode: string;
  state: AccessRequestState;
};

export type SearchReservation = {
  id: string;
  userId: string;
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
  userId: string;
  keywordDigest: string;
  page: number;
  status: SearchEventStatus;
  resultCount: number;
  durationMs: number;
  dataMode: "fixture";
  createdAt: string;
};

export interface AllowedUserRepository {
  has(userId: string): Promise<boolean>;
}

export interface AccessRequestRepository {
  findByUserId(userId: string): Promise<AccessRequestRecord | null>;
  createPending(input: AccessRequestRecord): Promise<AccessRequestRecord>;
}

export interface SearchEventRepository {
  save(input: SearchEventRecord): Promise<SearchEventRecord>;
}

export interface SearchRateLimitRepository {
  tryStart(input: { userId: string }): Promise<SearchReservation | null>;
  finish(input: {
    reservationId: string;
    outcome: SearchReservationOutcome;
    resultCount: number;
    durationMs: number;
    dataMode: "fixture";
  }): Promise<FinishedSearchReservation>;
}
