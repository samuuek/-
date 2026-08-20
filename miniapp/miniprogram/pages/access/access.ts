import type { AppGlobalData } from "../../app.js";
import type { SessionSnapshot, SessionStore } from "../../state/session.js";

const SEARCH_PAGE_ROUTE = "/pages/search/search";

type AccessPageData = {
  phase: "loading" | "pending" | "error" | "allowed";
  title: string;
  message: string;
  requestCode: string;
  showRetry: boolean;
};

type AccessPageModelDependencies = {
  sessionStore: SessionStore;
  setData(update: Partial<AccessPageData>): void;
  navigateToSearch(): boolean;
};

type AccessPageModel = ReturnType<typeof createAccessPageModel>;
type AccessPageInstance = {
  setData(update: Partial<AccessPageData>): void;
  __model?: AccessPageModel;
};

function createInitialData(): AccessPageData {
  return {
    phase: "loading",
    title: "正在确认访问权限",
    message: "请稍候，我们正在同步你的体验资格。",
    requestCode: "",
    showRetry: false
  };
}

export function createAccessPageModel(dependencies: AccessPageModelDependencies) {
  let unsubscribe: (() => void) | null = null;

  function render(snapshot: SessionSnapshot) {
    const nextData = resolveViewData(snapshot, dependencies.navigateToSearch);
    if (nextData) {
      dependencies.setData(nextData);
    }
  }

  return {
    start() {
      unsubscribe = dependencies.sessionStore.subscribe((snapshot) => {
        render(snapshot);
      });
      render(dependencies.sessionStore.getSnapshot());
      void dependencies.sessionStore.refresh().catch(() => undefined);
    },
    retry() {
      void dependencies.sessionStore.refresh().catch(() => undefined);
    },
    stop() {
      unsubscribe?.();
      unsubscribe = null;
    }
  };
}

function resolveViewData(
  snapshot: SessionSnapshot,
  navigateToSearchRoute: () => boolean
): Partial<AccessPageData> | null {
  if (snapshot.phase === "loading" || snapshot.phase === "idle") {
    return {
      phase: "loading",
      title: "正在确认访问权限",
      message: "请稍候，我们正在同步你的体验资格。",
      requestCode: "",
      showRetry: false
    };
  }

  if (snapshot.phase === "error") {
    return {
      phase: "error",
      title: "暂时无法确认资格",
      message: "请检查网络后重试，或稍后再回来。",
      requestCode: "",
      showRetry: true
    };
  }

  const accountStatus = snapshot.accountStatus;
  if (!accountStatus) {
    return {
      phase: "error",
      title: "暂时无法确认资格",
      message: "请检查网络后重试，或稍后再回来。",
      requestCode: "",
      showRetry: true
    };
  }

  if (accountStatus.allowed) {
    const navigated = navigateToSearchRoute();
    if (navigated) {
      return null;
    }

    return {
      phase: "allowed",
      title: "访问已开通",
      message: "正在进入视频搜索。",
      requestCode: "",
      showRetry: false
    };
  }

  return {
    phase: "pending",
    title: accountStatus.requestState === "not_requested" ? "等待管理员处理" : "申请审核中",
    message: accountStatus.requestState === "not_requested"
      ? "请联系管理员把你的体验账号加入白名单。"
      : "你的体验申请已经记录，请把下面的申请码发给管理员。",
    requestCode: accountStatus.requestCode ?? "",
    showRetry: true
  };
}

function navigateToSearch() {
  if (!SEARCH_PAGE_ROUTE) {
    return false;
  }

  wx.reLaunch({ url: SEARCH_PAGE_ROUTE });
  return true;
}

const accessPageDefinition = {
  data: createInitialData(),
  onLoad() {
    const app = getApp<{ globalData: AppGlobalData }>();
    const page = this as unknown as AccessPageInstance;
    page.__model = createAccessPageModel({
      sessionStore: app.globalData.sessionStore,
      setData: (update) => page.setData(update),
      navigateToSearch
    });
    page.__model.start();
  },
  onUnload() {
    const page = this as unknown as AccessPageInstance;
    page.__model?.stop();
    page.__model = undefined;
  },
  onRetryTap() {
    const page = this as unknown as AccessPageInstance;
    page.__model?.retry();
  }
};

if (typeof Page !== "undefined") {
  Page(accessPageDefinition);
}
