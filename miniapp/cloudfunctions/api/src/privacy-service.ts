import type { HashedUserId } from "./identity.js";
import type { FavoritesRepository, SearchEventRepository } from "./repositories.js";

type PrivacyServiceDependencies = {
  favorites: FavoritesRepository;
  searchEvents: SearchEventRepository;
};

export class PrivacyService {
  constructor(private readonly dependencies: PrivacyServiceDependencies) {}

  async clearSearches(userId: HashedUserId) {
    await this.dependencies.searchEvents.clearByUserId(userId);
    return { cleared: true as const };
  }

  async clearFavorites(userId: HashedUserId) {
    await this.dependencies.favorites.clearByUserId(userId);
    return { cleared: true as const };
  }
}
