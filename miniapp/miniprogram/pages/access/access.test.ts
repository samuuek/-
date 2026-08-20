import { describe, expect, it } from "vitest";

import type { SessionSnapshot } from "../../state/session.js";
import { createAccessPageModel } from "./access.js";

const pendingSnapshot: SessionSnapshot = {
  phase: "ready",
  accountStatus: {
    authenticated: true,
    allowed: false,
    requestState: "pending",
    requestCode: "REQ-1234",
    dataMode: "fixture"
  },
  errorCode: null
};

describe("createAccessPageModel", () => {
  it("does not call setData after the page has unloaded", async () => {
    let subscriber: ((snapshot: SessionSnapshot) => void) | undefined;
    const updates: unknown[] = [];
    const model = createAccessPageModel({
      sessionStore: {
        getSnapshot: () => pendingSnapshot,
        subscribe: (next) => {
          subscriber = next;
          return () => {
            subscriber = undefined;
          };
        },
        refresh: async () => pendingSnapshot.accountStatus!
      },
      setData: (update) => updates.push(update),
      navigateToSearch: () => false
    });

    model.start();
    const updateCountBeforeUnload = updates.length;
    model.stop();
    subscriber?.({ ...pendingSnapshot, phase: "loading" });

    expect(updates).toHaveLength(updateCountBeforeUnload);
  });
});
