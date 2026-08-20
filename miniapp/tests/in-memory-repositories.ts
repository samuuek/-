import type {
  AccessRequestRecord,
  AccessRequestRepository,
  AllowedUserRepository,
  FavoriteRecord,
  FavoritesRepository,
  FinishedSearchReservation,
  SearchEventRecord,
  SearchEventRepository,
  SearchRateLimitRepository,
  SearchReservation
} from "../cloudfunctions/api/src/repositories.js";
import type { HashedUserId } from "../cloudfunctions/api/src/identity.js";

type RawAccessRequestRecord = {
  userId: HashedUserId;
  requestCode: string;
  state: "pending" | "approved";
};

export class InMemoryAllowedUserRepository implements AllowedUserRepository {
  private readonly allowedUsers = new Set<HashedUserId>();

  async has(userId: HashedUserId) {
    return this.allowedUsers.has(userId);
  }

  async add(userId: HashedUserId) {
    this.allowedUsers.add(userId);
  }
}

export class InMemoryAccessRequestRepository implements AccessRequestRepository {
  private readonly requests = new Map<string, AccessRequestRecord>();

  async findByUserId(userId: HashedUserId) {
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

type Clock = {
  now(): Date;
};

type SearchReservationEntry = SearchReservation & {
  finishedAt?: string;
  outcome?: FinishedSearchReservation["outcome"];
  resultCount?: number;
  durationMs?: number;
  dataMode?: FinishedSearchReservation["dataMode"];
};

const TWO_SECONDS_MS = 2_000;
const ONE_HOUR_MS = 3_600_000;

export class InMemorySearchEventRepository implements SearchEventRepository {
  private readonly events: SearchEventRecord[] = [];

  async save(input: SearchEventRecord) {
    this.events.push(input);
    return input;
  }

  async clearByUserId(userId: HashedUserId) {
    const remainingEvents = this.events.filter((event) => event.userId !== userId);
    this.events.splice(0, this.events.length, ...remainingEvents);
  }

  list() {
    return [...this.events];
  }
}

export class InMemoryFavoritesRepository implements FavoritesRepository {
  private readonly favorites = new Map<string, FavoriteRecord>();

  async insertOrGet(input: FavoriteRecord) {
    const key = createFavoriteKey(input);
    const existing = this.favorites.get(key);

    if (existing) {
      return existing;
    }

    this.favorites.set(key, input);
    return input;
  }

  async listPageByUserId(input: { userId: HashedUserId; skip: number; limit: 11 }) {
    return [...this.favorites.values()]
      .filter((favorite) => favorite.userId === input.userId)
      .sort(compareFavoritesForList)
      .slice(input.skip, input.skip + input.limit);
  }

  async removeByUserIdAndVideo(input: {
    userId: HashedUserId;
    platform: FavoriteRecord["platform"];
    contentId: FavoriteRecord["contentId"];
  }) {
    this.favorites.delete(createFavoriteKey(input));
  }

  async clearByUserId(userId: HashedUserId) {
    for (const [key, favorite] of this.favorites.entries()) {
      if (favorite.userId === userId) {
        this.favorites.delete(key);
      }
    }
  }

  list() {
    return [...this.favorites.values()];
  }
}

export class InMemorySearchRateLimitRepository implements SearchRateLimitRepository {
  private readonly reservations: SearchReservationEntry[] = [];
  private sequence = 0;

  constructor(private readonly dependencies: { clock: Clock }) {}

  async tryStart(input: { userId: HashedUserId }) {
    const nowMs = this.dependencies.clock.now().getTime();
    const userReservations = this.reservations.filter((reservation) => reservation.userId === input.userId);

    if (userReservations.some((reservation) => nowMs - Date.parse(reservation.startedAt) < TWO_SECONDS_MS)) {
      return null;
    }

    const rollingHourReservations = userReservations.filter(
      (reservation) => nowMs - Date.parse(reservation.startedAt) < ONE_HOUR_MS
    );

    if (rollingHourReservations.length >= 30) {
      return null;
    }

    const reservation: SearchReservation = {
      id: `search-reservation-${++this.sequence}`,
      userId: input.userId,
      startedAt: this.dependencies.clock.now().toISOString()
    };

    this.reservations.push(reservation);
    return reservation;
  }

  async finish(input: {
    reservationId: string;
    outcome: FinishedSearchReservation["outcome"];
    resultCount: number;
    durationMs: number;
    dataMode: FinishedSearchReservation["dataMode"];
  }) {
    const reservation = this.reservations.find((entry) => entry.id === input.reservationId);

    if (!reservation) {
      throw new Error(`Unknown search reservation: ${input.reservationId}`);
    }

    if (reservation.finishedAt) {
      if (
        reservation.outcome !== input.outcome ||
        reservation.resultCount !== input.resultCount ||
        reservation.durationMs !== input.durationMs ||
        reservation.dataMode !== input.dataMode
      ) {
        throw new Error(`Search reservation already finished: ${input.reservationId}`);
      }

      return reservation as FinishedSearchReservation;
    }

    reservation.finishedAt = this.dependencies.clock.now().toISOString();
    reservation.outcome = input.outcome;
    reservation.resultCount = input.resultCount;
    reservation.durationMs = input.durationMs;
    reservation.dataMode = input.dataMode;

    return reservation as FinishedSearchReservation;
  }

  listReservations() {
    return this.reservations.map((reservation) => ({ ...reservation }));
  }
}

function createFavoriteKey(input: {
  userId: HashedUserId;
  platform: FavoriteRecord["platform"];
  contentId: FavoriteRecord["contentId"];
}) {
  return `${input.userId}|${input.platform}|${input.contentId}`;
}

function compareFavoritesForList(left: FavoriteRecord, right: FavoriteRecord) {
  const savedAtDifference = right.savedAt.localeCompare(left.savedAt);
  return savedAtDifference === 0 ? left.id.localeCompare(right.id) : savedAtDifference;
}
