import { describe, expect, it } from "vitest";

import type { AccountStatus } from "../../shared/domain.js";

import { createSessionStore } from "./session.js";

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, resolve, reject };
}

const pendingStatus: AccountStatus = {
  authenticated: true,
  allowed: false,
  requestState: "pending",
  requestCode: "REQ-PENDING",
  dataMode: "fixture"
};

const allowedStatus: AccountStatus = {
  authenticated: true,
  allowed: true,
  requestState: "approved",
  dataMode: "fixture"
};

describe("createSessionStore", () => {
  it("keeps the latest successful refresh when an older request resolves last", async () => {
    const slowRequest = createDeferred<AccountStatus>();
    const fastRequest = createDeferred<AccountStatus>();
    const requests = [slowRequest, fastRequest];
    const session = createSessionStore({
      loadAccountStatus: () => requests.shift()!.promise
    });

    const slow = session.refresh();
    const fast = session.refresh();

    fastRequest.resolve(allowedStatus);
    slowRequest.resolve(pendingStatus);

    await Promise.all([slow, fast]);

    expect(session.getSnapshot()).toMatchObject({
      phase: "ready",
      accountStatus: allowedStatus,
      errorCode: null
    });
  });

  it("does not let an older failed refresh overwrite the newer ready session", async () => {
    const slowRequest = createDeferred<AccountStatus>();
    const fastRequest = createDeferred<AccountStatus>();
    const requests = [slowRequest, fastRequest];
    const session = createSessionStore({
      loadAccountStatus: () => requests.shift()!.promise
    });

    const slow = session.refresh().catch((error: unknown) => error);
    const fast = session.refresh();

    fastRequest.resolve(allowedStatus);
    slowRequest.reject({ code: "SERVICE_UNAVAILABLE" });

    await Promise.all([slow, fast]);

    expect(session.getSnapshot()).toMatchObject({
      phase: "ready",
      accountStatus: allowedStatus,
      errorCode: null
    });
  });

  it("stops sending updates after unsubscribe", async () => {
    const request = createDeferred<AccountStatus>();
    const session = createSessionStore({
      loadAccountStatus: () => request.promise
    });
    const snapshots = [session.getSnapshot()];
    const unsubscribe = session.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });

    const refresh = session.refresh();
    unsubscribe();
    request.resolve(pendingStatus);
    await refresh;

    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]).toMatchObject({ phase: "loading" });
  });

  it("supports retry after a failed refresh and clears the stale error on success", async () => {
    const requests = [
      Promise.reject({ code: "SERVICE_UNAVAILABLE" }),
      Promise.resolve(allowedStatus)
    ];
    const session = createSessionStore({
      loadAccountStatus: () => requests.shift()!
    });

    await expect(session.refresh()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(session.getSnapshot()).toMatchObject({
      phase: "error",
      accountStatus: null,
      errorCode: "SERVICE_UNAVAILABLE"
    });

    await expect(session.refresh()).resolves.toEqual(allowedStatus);
    expect(session.getSnapshot()).toMatchObject({
      phase: "ready",
      accountStatus: allowedStatus,
      errorCode: null
    });
  });
});
