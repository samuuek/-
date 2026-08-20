import { parseCloudRequest, type CloudRequest } from "../../../shared/contracts.js";

import type { Favorite } from "../../../shared/domain.js";

import type { HashedUserId } from "./identity.js";
import type { FavoriteRecord, FavoritesRepository } from "./repositories.js";

type Clock = {
  now(): Date;
};

type FavoritesListRequest = Extract<CloudRequest, { operation: "favorites/list" }>["payload"];
type FavoritesAddRequest = Extract<CloudRequest, { operation: "favorites/add" }>["payload"];
type FavoritesRemoveRequest = Extract<CloudRequest, { operation: "favorites/remove" }>["payload"];

type FavoritesServiceDependencies = {
  favorites: FavoritesRepository;
  clock: Clock;
  createId(): string;
};

const FAVORITES_PAGE_SIZE = 10;

export class FavoritesService {
  constructor(private readonly dependencies: FavoritesServiceDependencies) {}

  async list(userId: HashedUserId, request: FavoritesListRequest) {
    const parsedRequest = parseFavoritesListRequest(request);
    const favorites = await this.dependencies.favorites.listByUserId(userId);
    const sorted = [...favorites].sort(compareFavoritesForList);
    const startIndex = (parsedRequest.page - 1) * FAVORITES_PAGE_SIZE;
    const pageItems = sorted.slice(startIndex, startIndex + FAVORITES_PAGE_SIZE + 1);

    return {
      items: pageItems.slice(0, FAVORITES_PAGE_SIZE).map(toFavorite),
      page: parsedRequest.page,
      hasMore: pageItems.length > FAVORITES_PAGE_SIZE
    };
  }

  async add(userId: HashedUserId, request: FavoritesAddRequest) {
    const parsedRequest = parseFavoritesAddRequest(request);
    const existing = await this.dependencies.favorites.findByUserIdAndVideo({
      userId,
      platform: parsedRequest.video.platform,
      contentId: parsedRequest.video.contentId
    });

    if (existing) {
      return toFavorite(existing);
    }

    const favorite: FavoriteRecord = {
      userId,
      id: this.dependencies.createId(),
      savedAt: this.dependencies.clock.now().toISOString(),
      ...parsedRequest.video
    };

    await this.dependencies.favorites.save(favorite);
    return toFavorite(favorite);
  }

  async remove(userId: HashedUserId, request: FavoritesRemoveRequest) {
    const parsedRequest = parseFavoritesRemoveRequest(request);

    await this.dependencies.favorites.removeByUserIdAndVideo({
      userId,
      platform: parsedRequest.platform,
      contentId: parsedRequest.contentId
    });

    return { removed: true as const };
  }
}

function parseFavoritesListRequest(input: FavoritesListRequest) {
  const parsed = parseCloudRequest({
    operation: "favorites/list",
    payload: input
  });

  if (parsed.operation !== "favorites/list") {
    throw new Error("Expected a favorites/list request");
  }

  return parsed.payload;
}

function parseFavoritesAddRequest(input: FavoritesAddRequest) {
  const parsed = parseCloudRequest({
    operation: "favorites/add",
    payload: input
  });

  if (parsed.operation !== "favorites/add") {
    throw new Error("Expected a favorites/add request");
  }

  return parsed.payload;
}

function parseFavoritesRemoveRequest(input: FavoritesRemoveRequest) {
  const parsed = parseCloudRequest({
    operation: "favorites/remove",
    payload: input
  });

  if (parsed.operation !== "favorites/remove") {
    throw new Error("Expected a favorites/remove request");
  }

  return parsed.payload;
}

function compareFavoritesForList(left: FavoriteRecord, right: FavoriteRecord) {
  const savedAtDifference = right.savedAt.localeCompare(left.savedAt);

  if (savedAtDifference !== 0) {
    return savedAtDifference;
  }

  return left.id.localeCompare(right.id);
}

function toFavorite(record: FavoriteRecord): Favorite {
  const { userId: _, ...favorite } = record;
  return favorite;
}
