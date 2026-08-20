export type AccessRequestState = "pending" | "approved";

export type AccessRequestRecord = {
  userId: string;
  requestCode: string;
  state: AccessRequestState;
};

export interface AllowedUserRepository {
  has(userId: string): Promise<boolean>;
}

export interface AccessRequestRepository {
  findByUserId(userId: string): Promise<AccessRequestRecord | null>;
  createPending(input: AccessRequestRecord): Promise<AccessRequestRecord>;
}
