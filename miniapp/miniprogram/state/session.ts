import type { AccountStatus } from "../../shared/domain.js";

import {
  callCloud,
  toClientError,
  type ClientErrorCode,
  type CloudFunctionAdapter
} from "../services/cloud-api.js";

export type SessionPhase = "idle" | "loading" | "ready" | "error";

export type SessionSnapshot = {
  phase: SessionPhase;
  accountStatus: AccountStatus | null;
  errorCode: ClientErrorCode | null;
};

export type SessionStore = ReturnType<typeof createSessionStore>;

type SessionStoreDependencies = {
  loadAccountStatus(): Promise<AccountStatus>;
};

type SessionSubscriber = (snapshot: SessionSnapshot) => void;

export function createSessionStore(dependencies: SessionStoreDependencies) {
  let latestGeneration = 0;
  let snapshot: SessionSnapshot = {
    phase: "idle",
    accountStatus: null,
    errorCode: null
  };
  const subscribers = new Set<SessionSubscriber>();

  function notify() {
    for (const subscriber of subscribers) {
      subscriber(snapshot);
    }
  }

  function setSnapshot(nextSnapshot: SessionSnapshot) {
    snapshot = nextSnapshot;
    notify();
  }

  async function refresh() {
    const generation = latestGeneration + 1;
    latestGeneration = generation;
    setSnapshot({
      phase: "loading",
      accountStatus: snapshot.accountStatus,
      errorCode: null
    });

    try {
      const accountStatus = await dependencies.loadAccountStatus();
      if (generation !== latestGeneration) {
        return accountStatus;
      }

      setSnapshot({
        phase: "ready",
        accountStatus,
        errorCode: null
      });

      return accountStatus;
    } catch (error) {
      const clientError = toClientError(error);
      if (generation !== latestGeneration) {
        throw clientError;
      }

      setSnapshot({
        phase: "error",
        accountStatus: snapshot.accountStatus,
        errorCode: clientError.code
      });

      throw clientError;
    }
  }

  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(subscriber: SessionSubscriber) {
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
      };
    },
    refresh
  };
}

export function refreshSession(cloud: CloudFunctionAdapter) {
  return callCloud<AccountStatus>(cloud, {
    operation: "account/status",
    payload: {}
  });
}
