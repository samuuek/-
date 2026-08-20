import type {
  AccessRequestRecord,
  AccessRequestRepository,
  AllowedUserRepository
} from "../cloudfunctions/api/src/repositories.js";

type RawAccessRequestRecord = {
  userId: string;
  requestCode: string;
  state: "pending" | "approved";
};

export class InMemoryAllowedUserRepository implements AllowedUserRepository {
  private readonly allowedUsers = new Set<string>();

  async has(userId: string) {
    return this.allowedUsers.has(userId);
  }

  async add(userId: string) {
    this.allowedUsers.add(userId);
  }
}

export class InMemoryAccessRequestRepository implements AccessRequestRepository {
  private readonly requests = new Map<string, AccessRequestRecord>();

  async findByUserId(userId: string) {
    return this.requests.get(userId) ?? null;
  }

  async createPending(input: AccessRequestRecord) {
    const existing = this.requests.get(input.userId);
    if (existing) {
      return existing;
    }

    this.requests.set(input.userId, input);
    return input;
  }

  list() {
    return [...this.requests.values()];
  }

  async seed(input: RawAccessRequestRecord) {
    this.requests.set(input.userId, input as AccessRequestRecord);
  }
}
