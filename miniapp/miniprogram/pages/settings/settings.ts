import type { AppGlobalData } from "../../app.js";
import type { CloudFunctionAdapter } from "../../services/cloud-api.js";
import { CloudClientError, callCloud, toClientError } from "../../services/cloud-api.js";
import type { DataMode } from "../../../shared/domain.js";

export type SettingsPageData = {
  dataMode: DataMode;
  modeLabel: string;
  searchRetention: string;
  securityLogRetention: string;
  favoritesRetention: string;
  isClearing: boolean;
  notice: string;
  errorCode: string | null;
};

type ConfirmationOptions = {
  confirmed: boolean;
};

type NativeModal = {
  showModal(options: { title: string; content: string; confirmText: string; cancelText: string }): Promise<{ confirm: boolean; cancel: boolean }>;
};

type SettingsPageModelDependencies = {
  cloud: CloudFunctionAdapter;
  setData(update: SettingsPageData): void;
  dataMode?(): DataMode;
  isAllowed?(): boolean;
};

export class ConfirmationRequiredError extends Error {
  readonly code = "CONFIRMATION_REQUIRED";

  constructor() {
    super("Confirmation is required.");
    this.name = "ConfirmationRequiredError";
  }
}

function initialSnapshot(dataMode: DataMode = "fixture"): SettingsPageData {
  return {
    dataMode,
    modeLabel: dataMode === "fixture" ? "测试数据" : "",
    searchRetention: "搜索记录：30 天自动删除",
    securityLogRetention: "安全日志：30 天自动删除",
    favoritesRetention: "收藏：直到你主动删除或清空",
    isClearing: false,
    notice: "",
    errorCode: null
  };
}

export async function requestDestructiveConfirmation(modal: NativeModal, title: string) {
  const response = await modal.showModal({
    title,
    content: "此操作无法撤销，请确认后继续。",
    confirmText: "确认清空",
    cancelText: "取消"
  });
  return response.confirm === true;
}

export function createSettingsPageModel(dependencies: SettingsPageModelDependencies) {
  let active = true;
  let snapshot = initialSnapshot(dependencies.dataMode?.() ?? "fixture");
  let currentClear: Promise<void> | null = null;

  function render(nextSnapshot: SettingsPageData) {
    if (!active) {
      return;
    }
    snapshot = nextSnapshot;
    dependencies.setData(snapshot);
  }

  function ensureAllowed() {
    if (!active) {
      throw new CloudClientError("SERVICE_UNAVAILABLE");
    }
    if (dependencies.isAllowed?.() === false) {
      throw new CloudClientError("ACCESS_DENIED");
    }
  }

  function clear(
    operation: "privacy/clear-searches" | "privacy/clear-favorites",
    options: ConfirmationOptions,
    successNotice: string
  ) {
    if (!options.confirmed) {
      return Promise.reject(new ConfirmationRequiredError());
    }
    if (currentClear) {
      return currentClear;
    }
    ensureAllowed();
    render({ ...snapshot, isClearing: true, notice: "", errorCode: null });

    const pending = callCloud(dependencies.cloud, { operation, payload: {} })
      .then(() => {
        if (active) {
          render({ ...snapshot, isClearing: false, notice: successNotice, errorCode: null });
        }
      })
      .catch((error: unknown) => {
        const clientError = toClientError(error);
        if (active) {
          render({ ...snapshot, isClearing: false, notice: "", errorCode: clientError.code });
        }
        throw clientError;
      })
      .finally(() => {
        if (currentClear === pending) {
          currentClear = null;
        }
      });
    currentClear = pending;
    return pending;
  }

  return {
    getSnapshot() {
      return snapshot;
    },
    clearFavorites(options: ConfirmationOptions) {
      return clear("privacy/clear-favorites", options, "收藏已清空");
    },
    clearSearches(options: ConfirmationOptions) {
      return clear("privacy/clear-searches", options, "搜索记录已清空");
    },
    dispose() {
      active = false;
    }
  };
}

type SettingsPageInstance = {
  setData(update: SettingsPageData): void;
  __model?: ReturnType<typeof createSettingsPageModel>;
};

function nativeModal(): NativeModal {
  return (wx as unknown as NativeModal);
}

export const settingsPageDefinition = {
  data: initialSnapshot(),
  onLoad() {
    const app = getApp<{ globalData: AppGlobalData }>();
    const page = this as unknown as SettingsPageInstance;
    page.__model = createSettingsPageModel({
      cloud: wx.cloud,
      setData: (update) => page.setData(update),
      dataMode: () => app.globalData.sessionStore.getSnapshot().accountStatus?.dataMode ?? "fixture",
      isAllowed: () => app.globalData.sessionStore.getSnapshot().accountStatus?.allowed === true
    });
  },
  onUnload() {
    const page = this as unknown as SettingsPageInstance;
    page.__model?.dispose();
    page.__model = undefined;
  },
  async onClearFavoritesTap() {
    const page = this as unknown as SettingsPageInstance;
    try {
      const confirmed = await requestDestructiveConfirmation(nativeModal(), "清空全部收藏");
      if (confirmed) {
        await page.__model?.clearFavorites({ confirmed: true });
      }
    } catch {
      return;
    }
  },
  async onClearSearchesTap() {
    const page = this as unknown as SettingsPageInstance;
    try {
      const confirmed = await requestDestructiveConfirmation(nativeModal(), "清空搜索记录");
      if (confirmed) {
        await page.__model?.clearSearches({ confirmed: true });
      }
    } catch {
      return;
    }
  }
};

if (typeof Page !== "undefined") {
  Page(settingsPageDefinition);
}
