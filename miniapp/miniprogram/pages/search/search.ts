import type { AppGlobalData } from "../../app.js";
import type { CloudFunctionAdapter } from "../../services/cloud-api.js";
import { CloudClientError, callCloud, toClientError } from "../../services/cloud-api.js";
import { isOfficialContentUrl } from "../../components/video-card/video-card.js";
import type { NormalizedVideo } from "../../../shared/domain.js";

const FIXTURE_BANNER = "测试数据，不代表抖音实时结果";

type SearchResponse = {
  items: NormalizedVideo[];
  page: number;
  hasMore: boolean;
  dataMode: "fixture";
};

type SearchCard = NormalizedVideo & {
  isFavorite: boolean;
  canOpenOfficialUrl: boolean;
};

export type SearchPageData = {
  keyword: string;
  items: SearchCard[];
  dataMode: "fixture" | null;
  banner: string;
  hasMore: boolean;
  isSearching: boolean;
  isLoadingNextPage: boolean;
  errorCode: string | null;
};

type SearchPageModelDependencies = {
  cloud: CloudFunctionAdapter;
  setData(update: SearchPageData): void;
  isAllowed?(): boolean;
};

function initialSnapshot(): SearchPageData {
  return {
    keyword: "",
    items: [],
    dataMode: null,
    banner: "",
    hasMore: false,
    isSearching: false,
    isLoadingNextPage: false,
    errorCode: null
  };
}

function toCard(video: NormalizedVideo, isFavorite = false): SearchCard {
  return {
    ...video,
    isFavorite,
    canOpenOfficialUrl: isOfficialContentUrl(video)
  };
}

function mergeCards(current: SearchCard[], next: NormalizedVideo[]) {
  const seen = new Set(current.map((item) => item.contentId));
  const appended: SearchCard[] = [];
  for (const item of next) {
    if (seen.has(item.contentId)) {
      continue;
    }
    seen.add(item.contentId);
    appended.push(toCard(item));
  }
  return [...current, ...appended];
}

export function resolveOfficialNavigationUrl(
  items: Array<Pick<NormalizedVideo, "contentId" | "officialUrl"> & { dataMode: string }>,
  contentId: string,
  proposedUrl: string
): string | null {
  const item = items.find((candidate) => candidate.contentId === contentId);
  if (!item || item.officialUrl !== proposedUrl || !isOfficialContentUrl(item)) {
    return null;
  }
  return item.officialUrl;
}

export function createSearchPageModel(dependencies: SearchPageModelDependencies) {
  let latestGeneration = 0;
  let currentPage = 0;
  let snapshot = initialSnapshot();
  let active = true;

  function render(nextSnapshot: SearchPageData) {
    if (!active) {
      return;
    }
    snapshot = nextSnapshot;
    dependencies.setData(snapshot);
  }

  function ensureActive() {
    if (!active) {
      throw new CloudClientError("SERVICE_UNAVAILABLE");
    }
  }

  function ensureAllowed() {
    if (dependencies.isAllowed?.() === false) {
      throw new CloudClientError("ACCESS_DENIED");
    }
  }

  async function request(keyword: string, page: number): Promise<SearchResponse> {
    return callCloud<SearchResponse>(dependencies.cloud, {
      operation: "search/videos",
      payload: { keyword, page }
    });
  }

  return {
    getSnapshot() {
      return snapshot;
    },
    dispose() {
      active = false;
      latestGeneration += 1;
    },
    async search(rawKeyword: string) {
      const keyword = rawKeyword.trim();
      if (!keyword || (snapshot.isSearching && snapshot.keyword === keyword)) {
        throw new CloudClientError("INVALID_REQUEST");
      }
      ensureActive();
      ensureAllowed();

      const generation = latestGeneration + 1;
      latestGeneration = generation;
      render({ ...snapshot, keyword, isSearching: true, isLoadingNextPage: false, errorCode: null });

      try {
        const response = await request(keyword, 1);
        if (!active || generation !== latestGeneration) {
          return;
        }
        render({
          keyword,
          items: response.items.map((item) => toCard(item)),
          dataMode: response.dataMode,
          banner: response.dataMode === "fixture" ? FIXTURE_BANNER : "",
          hasMore: response.hasMore,
          isSearching: false,
          isLoadingNextPage: false,
          errorCode: null
        });
        currentPage = response.page;
      } catch (error) {
        const clientError = toClientError(error);
        if (active && generation === latestGeneration) {
          render({ ...snapshot, isSearching: false, errorCode: clientError.code });
        }
        throw clientError;
      }
    },
    async loadNextPage() {
      if (snapshot.isSearching || snapshot.isLoadingNextPage || !snapshot.hasMore || !snapshot.keyword) {
        throw new CloudClientError("INVALID_REQUEST");
      }
      ensureActive();
      ensureAllowed();

      const generation = latestGeneration;
      const nextPage = currentPage + 1;
      render({ ...snapshot, isLoadingNextPage: true, errorCode: null });

      try {
        const response = await request(snapshot.keyword, nextPage);
        if (!active || generation !== latestGeneration) {
          return;
        }
        render({
          ...snapshot,
          items: mergeCards(snapshot.items, response.items),
          dataMode: response.dataMode,
          banner: response.dataMode === "fixture" ? FIXTURE_BANNER : "",
          hasMore: response.hasMore,
          isLoadingNextPage: false,
          errorCode: null
        });
        currentPage = response.page;
      } catch (error) {
        const clientError = toClientError(error);
        if (active && generation === latestGeneration) {
          render({ ...snapshot, isLoadingNextPage: false, errorCode: clientError.code });
        }
        throw clientError;
      }
    },
    async favorite(contentId: string) {
      const index = snapshot.items.findIndex((item) => item.contentId === contentId);
      if (index < 0 || snapshot.items[index]?.isFavorite) {
        throw new CloudClientError("INVALID_REQUEST");
      }
      ensureActive();
      ensureAllowed();

      const searchGeneration = latestGeneration;
      const resultsSnapshotAtStart = snapshot;
      const original = snapshot.items[index]!;
      const { isFavorite: _isFavorite, canOpenOfficialUrl: _canOpenOfficialUrl, ...video } = original;
      const optimisticItems = snapshot.items.map((item) =>
        item.contentId === contentId ? { ...item, isFavorite: true } : item
      );
      render({ ...snapshot, items: optimisticItems, errorCode: null });

      try {
        await callCloud(dependencies.cloud, {
          operation: "favorites/add",
          payload: { video }
        });
      } catch (error) {
        const clientError = toClientError(error);
        if (!active || searchGeneration !== latestGeneration) {
          throw clientError;
        }
        render({
          ...snapshot,
          items: snapshot.items.map((item) =>
            item.contentId === contentId && resultsSnapshotAtStart.items[index]?.contentId === contentId
              ? { ...item, isFavorite: false }
              : item
          ),
          errorCode: clientError.code
        });
        throw clientError;
      }
    }
  };
}

type SearchPageInstance = {
  data: SearchPageData;
  setData(update: SearchPageData): void;
  __model?: ReturnType<typeof createSearchPageModel>;
};

export const searchPageDefinition = {
  data: initialSnapshot(),
  onLoad() {
    const app = getApp<{ globalData: AppGlobalData }>();
    const page = this as unknown as SearchPageInstance;
    page.__model = createSearchPageModel({
      cloud: wx.cloud,
      setData: (update) => page.setData(update),
      isAllowed: () => app.globalData.sessionStore.getSnapshot().accountStatus?.allowed === true
    });
  },
  onUnload() {
    const page = this as unknown as SearchPageInstance;
    page.__model?.dispose();
    page.__model = undefined;
  },
  onKeywordInput(event: { detail: { value: string } }) {
    const page = this as unknown as SearchPageInstance;
    page.setData({ ...page.data, keyword: event.detail.value });
  },
  onSearchTap() {
    const page = this as unknown as SearchPageInstance;
    if (page.data.isSearching || !page.data.keyword.trim()) {
      return;
    }
    void page.__model?.search(page.data.keyword).catch(() => undefined);
  },
  onLoadNextPageTap() {
    const page = this as unknown as SearchPageInstance;
    if (page.data.isLoadingNextPage || !page.data.hasMore) {
      return;
    }
    void page.__model?.loadNextPage().catch(() => undefined);
  },
  onFavorite(event: { detail: { contentId?: string } }) {
    const contentId = event.detail.contentId;
    if (!contentId) {
      return;
    }
    const page = this as unknown as SearchPageInstance;
    void page.__model?.favorite(contentId).catch(() => undefined);
  },
  onOfficial(event: { detail: { contentId?: string; officialUrl?: string } }) {
    const contentId = event.detail.contentId;
    const proposedUrl = event.detail.officialUrl;
    if (!contentId || !proposedUrl) {
      return;
    }
    const page = this as unknown as SearchPageInstance;
    const officialUrl = resolveOfficialNavigationUrl(page.data.items, contentId, proposedUrl);
    if (!officialUrl) {
      return;
    }
    wx.setClipboardData({
      data: officialUrl,
      success: () => wx.showToast({ title: "官方链接已复制", icon: "none" })
    });
  }
};

if (typeof Page !== "undefined") {
  Page(searchPageDefinition);
}
