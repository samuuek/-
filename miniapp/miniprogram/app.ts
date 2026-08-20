import { refreshSession, createSessionStore, type SessionStore } from "./state/session.js";

export type AppGlobalData = {
  sessionStore: SessionStore;
};

const sessionStore = createSessionStore({
  loadAccountStatus: () => refreshSession(wx.cloud)
});

App<{
  globalData: AppGlobalData;
  onLaunch(): void;
}>({
  globalData: {
    sessionStore
  },
  onLaunch() {
    wx.cloud.init({
      traceUser: true
    });
  }
});
