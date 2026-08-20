import type { AppGlobalData } from "../../app.js";
import type { CloudFunctionAdapter } from "../../services/cloud-api.js";
import { CloudClientError, callCloud, toClientError } from "../../services/cloud-api.js";
import type { Favorite } from "../../../shared/domain.js";

export type FavoritesPageData = {
  items: Favorite[];
  hasMore: boolean;
  isLoading: boolean;
  isLoadingNextPage: boolean;
  errorCode: string | null;
};

type FavoritesResponse = {
  items: Favorite[];
  page: number;
  hasMore: boolean;
};

type FavoritesPageModelDependencies = {
  cloud: CloudFunctionAdapter;
  setData(update: FavoritesPageData): void;
  isAllowed?(): boolean;
};

type RemovalOverlay = {
  contentId: string;
  state: "pending" | "succeeded";
};

function initialSnapshot(): FavoritesPageData {
  return {
    items: [],
    hasMore: false,
    isLoading: false,
    isLoadingNextPage: false,
    errorCode: null
  };
}

function mergeFavorites(current: Favorite[], next: Favorite[]) {
  const seen = new Set(current.map((item) => item.id));
  const appended: Favorite[] = [];
  for (const item of next) {
    if (seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    appended.push(item);
  }
  return [...current, ...appended];
}

export function createFavoritesPageModel(dependencies: FavoritesPageModelDependencies) {
  let active = true;
  let latestGeneration = 0;
  let currentPage = 0;
  let snapshot = initialSnapshot();
  let baseItems: Favorite[] = [];
  let activeLoad: Promise<void> | null = null;
  let activeNextPageLoad: Promise<void> | null = null;
  const activeRemovals = new Map<string, Promise<void>>();
  const removalOverlays = new Map<string, RemovalOverlay>();

  function render(nextSnapshot: FavoritesPageData) {
    if (!active) {
      return;
    }
    snapshot = nextSnapshot;
    dependencies.setData(snapshot);
  }

  function ensureActiveAndAllowed() {
    if (!active) {
      throw new CloudClientError("SERVICE_UNAVAILABLE");
    }
    if (dependencies.isAllowed?.() === false) {
      throw new CloudClientError("ACCESS_DENIED");
    }
  }

  function visibleItems() {
    return baseItems.filter((item) => removalOverlays.get(item.id)?.contentId !== item.contentId);
  }

  function rejectSafely(error: unknown, update: Partial<FavoritesPageData> = {}) {
    const clientError = toClientError(error);
    if (active) {
      render({
        ...snapshot,
        ...update,
        errorCode: clientError.code
      });
    }
    return Promise.reject(clientError);
  }

  async function requestPage(page: number) {
    return callCloud<FavoritesResponse>(dependencies.cloud, {
      operation: "favorites/list",
      payload: { page }
    });
  }

  function load() {
    if (activeLoad) {
      return activeLoad;
    }
    try {
      ensureActiveAndAllowed();
    } catch (error) {
      return rejectSafely(error, { isLoading: false, isLoadingNextPage: false });
    }
    const generation = latestGeneration + 1;
    latestGeneration = generation;
    render({ ...snapshot, isLoading: true, isLoadingNextPage: false, errorCode: null });

    const pending = requestPage(1)
      .then((response) => {
        if (active && generation === latestGeneration) {
          currentPage = response.page;
          baseItems = mergeFavorites([], response.items);
          render({
            items: visibleItems(),
            hasMore: response.hasMore,
            isLoading: false,
            isLoadingNextPage: false,
            errorCode: null
          });
        }
      })
      .catch((error: unknown) => {
        const clientError = toClientError(error);
        if (active && generation === latestGeneration) {
          render({ ...snapshot, isLoading: false, isLoadingNextPage: false, errorCode: clientError.code });
        }
        throw clientError;
      })
      .finally(() => {
        if (activeLoad === pending) {
          activeLoad = null;
        }
      });
    activeLoad = pending;
    return pending;
  }

  function loadNextPage() {
    if (activeNextPageLoad) {
      return activeNextPageLoad;
    }
    if (snapshot.isLoading || !snapshot.hasMore) {
      return Promise.reject(new CloudClientError("INVALID_REQUEST"));
    }
    try {
      ensureActiveAndAllowed();
    } catch (error) {
      return rejectSafely(error, { isLoadingNextPage: false });
    }
    const generation = latestGeneration;
    const page = currentPage + 1;
    render({ ...snapshot, isLoadingNextPage: true, errorCode: null });

    const pending = requestPage(page)
      .then((response) => {
        if (active && generation === latestGeneration) {
          currentPage = response.page;
          baseItems = mergeFavorites(baseItems, response.items);
          render({
            ...snapshot,
            items: visibleItems(),
            hasMore: response.hasMore,
            isLoadingNextPage: false,
            errorCode: null
          });
        }
      })
      .catch((error: unknown) => {
        const clientError = toClientError(error);
        if (active && generation === latestGeneration) {
          render({ ...snapshot, isLoadingNextPage: false, errorCode: clientError.code });
        }
        throw clientError;
      })
      .finally(() => {
        if (activeNextPageLoad === pending) {
          activeNextPageLoad = null;
        }
      });
    activeNextPageLoad = pending;
    return pending;
  }

  function remove(favoriteId: string) {
    const existingRequest = activeRemovals.get(favoriteId);
    if (existingRequest) {
      return existingRequest;
    }
    try {
      ensureActiveAndAllowed();
    } catch (error) {
      return rejectSafely(error);
    }
    const index = snapshot.items.findIndex((item) => item.id === favoriteId);
    if (index < 0) {
      return Promise.reject(new CloudClientError("NOT_FOUND"));
    }
    const removed = snapshot.items[index]!;
    const overlay: RemovalOverlay = { contentId: removed.contentId, state: "pending" };
    removalOverlays.set(favoriteId, overlay);
    render({ ...snapshot, items: visibleItems(), errorCode: null });

    const pending = callCloud(dependencies.cloud, {
      operation: "favorites/remove" as const,
      payload: { platform: removed.platform, contentId: removed.contentId }
    })
      .then(() => {
        if (removalOverlays.get(favoriteId) === overlay) {
          overlay.state = "succeeded";
        }
      })
      .catch((error: unknown) => {
        const clientError = toClientError(error);
        if (removalOverlays.get(favoriteId) === overlay) {
          removalOverlays.delete(favoriteId);
          if (active) {
            render({ ...snapshot, items: visibleItems(), errorCode: clientError.code });
          }
        }
        throw clientError;
      })
      .finally(() => {
        if (activeRemovals.get(favoriteId) === pending) {
          activeRemovals.delete(favoriteId);
        }
      });
    activeRemovals.set(favoriteId, pending);
    return pending;
  }

  return {
    getSnapshot() {
      return snapshot;
    },
    load,
    loadNextPage,
    remove,
    dispose() {
      active = false;
      latestGeneration += 1;
    }
  };
}

type FavoritesPageInstance = {
  data: FavoritesPageData;
  setData(update: FavoritesPageData): void;
  __model?: ReturnType<typeof createFavoritesPageModel>;
};

export const favoritesPageDefinition = {
  data: initialSnapshot(),
  onLoad() {
    const app = getApp<{ globalData: AppGlobalData }>();
    const page = this as unknown as FavoritesPageInstance;
    page.__model = createFavoritesPageModel({
      cloud: wx.cloud,
      setData: (update) => page.setData(update),
      isAllowed: () => app.globalData.sessionStore.getSnapshot().accountStatus?.allowed === true
    });
  },
  onShow() {
    const page = this as unknown as FavoritesPageInstance;
    void page.__model?.load().catch(() => undefined);
  },
  onUnload() {
    const page = this as unknown as FavoritesPageInstance;
    page.__model?.dispose();
    page.__model = undefined;
  },
  onLoadNextPageTap() {
    const page = this as unknown as FavoritesPageInstance;
    if (page.data.isLoadingNextPage || !page.data.hasMore) {
      return;
    }
    void page.__model?.loadNextPage().catch(() => undefined);
  },
  onRemoveTap(event: { currentTarget: { dataset: { favoriteId?: string } } }) {
    const favoriteId = event.currentTarget.dataset.favoriteId;
    if (!favoriteId) {
      return;
    }
    const page = this as unknown as FavoritesPageInstance;
    void page.__model?.remove(favoriteId).catch(() => undefined);
  }
};

if (typeof Page !== "undefined") {
  Page(favoritesPageDefinition);
}
