import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Platform } from "../../src/domain/video";
import { CredentialStore, UnsafeCredentialValueError } from "../security/credential-store";
import {
  createPlaywrightPersistentContextLauncher,
  SessionManager,
  type PersistentBrowserContext,
} from "./session-manager";

function contextStub(): PersistentBrowserContext {
  return {
    close: vi.fn(async () => undefined),
    openLoginPage: vi.fn(async () => undefined),
  };
}

function recoveryPageStub() {
  return {
    bringToFront: vi.fn(async (): Promise<void> => undefined),
    close: vi.fn(async (): Promise<void> => undefined),
    isClosed: vi.fn(() => false),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
}

function metadataStoreStub() {
  const statuses = new Map<Platform, "logged-out" | "authenticated" | "expired" | "verification-required">();
  return {
    availability: { available: true } as const,
    load: vi.fn(async (platform: Platform) => {
      const status = statuses.get(platform);
      return status === undefined
        ? null
        : {
          platform,
          profileDirectory: path.join("C:", "radar-data", "sessions", platform),
          status,
          lastVerifiedAt: status === "authenticated" ? "2026-08-16T09:00:00.000Z" : null,
        };
    }),
    save: vi.fn(async (record: { platform: Platform; status: typeof statuses extends Map<Platform, infer T> ? T : never }) => {
      statuses.set(record.platform, record.status);
      return { status: "stored" } as const;
    }),
    remove: vi.fn(async (platform: Platform) => {
      statuses.delete(platform);
    }),
  };
}

describe("Playwright persistent login browser", () => {
  it("launches the installed Microsoft Edge channel without a bundled Chromium download", async () => {
    const page = {
      goto: vi.fn(async () => undefined),
      bringToFront: vi.fn(async () => undefined),
    };
    const rawContext = {
      pages: vi.fn(() => [page]),
      newPage: vi.fn(async () => page),
      cookies: vi.fn(async () => []),
      close: vi.fn(async () => undefined),
    };
    const launchPersistentContext = vi.fn(async () => rawContext);
    const launcher = createPlaywrightPersistentContextLauncher({ launchPersistentContext } as never);

    const context = await launcher(path.join("C:", "radar-data", "sessions", "douyin"), { headless: false });
    await context.openLoginPage("https://www.douyin.com/");

    expect(launchPersistentContext).toHaveBeenCalledWith(
      path.join("C:", "radar-data", "sessions", "douyin"),
      { headless: false, channel: "msedge" },
    );
    expect(page.goto).toHaveBeenCalledWith("https://www.douyin.com/", { waitUntil: "domcontentloaded" });
    expect(page.bringToFront).toHaveBeenCalledOnce();
  });

  it("reuses one startup blank page and closes redundant blank tabs before connector navigation", async () => {
    const blankPage = {
      url: vi.fn(() => "about:blank"),
      close: vi.fn(async () => undefined),
      isClosed: vi.fn(() => false),
    };
    const redundantBlankPage = {
      url: vi.fn(() => "about:blank"),
      close: vi.fn(async () => undefined),
      isClosed: vi.fn(() => false),
    };
    const newlyCreatedPage = {
      url: vi.fn(() => "about:blank"),
      close: vi.fn(async () => undefined),
      isClosed: vi.fn(() => false),
    };
    const rawContext = {
      pages: vi.fn(() => [blankPage, redundantBlankPage]),
      newPage: vi.fn(async () => newlyCreatedPage),
      cookies: vi.fn(async () => []),
      close: vi.fn(async () => undefined),
    };
    const launcher = createPlaywrightPersistentContextLauncher({
      launchPersistentContext: vi.fn(async () => rawContext),
    } as never);

    const context = await launcher(path.join("C:", "radar-data", "sessions", "douyin"), { headless: false });
    await expect(context.newPage!()).resolves.toBe(blankPage);

    expect(rawContext.newPage).not.toHaveBeenCalled();
    expect(redundantBlankPage.close).toHaveBeenCalledOnce();
    expect(blankPage.close).not.toHaveBeenCalled();
  });
});

describe("SessionManager platform isolation", () => {
  it("isolates search and trending recovery pages by owner and expected route", async () => {
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: metadataStoreStub(),
      launchPersistentContext: vi.fn(async () => contextStub()),
    });
    const searchPage = recoveryPageStub();
    const trendingPage = recoveryPageStub();

    await manager.retainRecoveryPage("douyin", searchPage, { owner: "search", expectedRoute: "search" });
    await manager.retainRecoveryPage("douyin", trendingPage, { owner: "trending", expectedRoute: "trending" });

    expect(searchPage.close).not.toHaveBeenCalled();
    expect(trendingPage.close).not.toHaveBeenCalled();
    await expect(manager.focusRecoveryPage("douyin", {
      owner: "trending", expectedRoute: "trending",
    })).resolves.toBe("focused");
    expect(trendingPage.bringToFront).toHaveBeenCalledTimes(2);
    expect(searchPage.bringToFront).toHaveBeenCalledOnce();
    await expect(manager.claimRecoveryPage("douyin", {
      owner: "trending", expectedRoute: "search",
    })).resolves.toBeNull();
    await expect(manager.claimRecoveryPage("douyin", {
      owner: "trending", expectedRoute: "trending",
    })).resolves.toBe(trendingPage);
    await expect(manager.claimRecoveryPage("douyin", {
      owner: "search", expectedRoute: "search",
    })).resolves.toBe(searchPage);
  });
  it("retains, focuses, and atomically claims one live recovery page", async () => {
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: metadataStoreStub(),
      launchPersistentContext: vi.fn(async () => contextStub()),
    });
    const page = recoveryPageStub();

    await manager.retainRecoveryPage("douyin", page);

    expect(page.bringToFront).toHaveBeenCalledOnce();
    await expect(manager.focusRecoveryPage("douyin")).resolves.toBe("focused");
    expect(page.bringToFront).toHaveBeenCalledTimes(2);
    await expect(manager.claimRecoveryPage("douyin")).resolves.toBe(page);
    await expect(manager.claimRecoveryPage("douyin")).resolves.toBeNull();
    expect(page.close).not.toHaveBeenCalled();
  });

  it("replaces the prior recovery page and closes it within a bounded timeout", async () => {
    vi.useFakeTimers();
    try {
      const manager = new SessionManager({
        userDataDirectory: path.join("C:", "radar-data"),
        credentialStore: metadataStoreStub(),
        launchPersistentContext: vi.fn(async () => contextStub()),
      });
      const stuck = recoveryPageStub();
      stuck.close.mockImplementation(() => new Promise<void>(() => undefined));
      const replacement = recoveryPageStub();
      await manager.retainRecoveryPage("douyin", stuck);

      const replacing = manager.retainRecoveryPage("douyin", replacement);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(replacement.bringToFront).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await replacing;

      expect(stuck.close).toHaveBeenCalledOnce();
      expect(replacement.bringToFront).toHaveBeenCalledOnce();
      await expect(manager.claimRecoveryPage("douyin")).resolves.toBe(replacement);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the official login page in the persistent profile when no live page remains", async () => {
    const context = contextStub();
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: metadataStoreStub(),
      launchPersistentContext: vi.fn(async () => context),
    });

    await expect(manager.focusRecoveryPage("xiaohongshu")).resolves.toBe("opened-login");

    expect(context.openLoginPage).toHaveBeenCalledWith("https://www.xiaohongshu.com/");
  });

  it("closes retained recovery pages on clear and all platform resources on shutdown", async () => {
    const contexts = new Map<Platform, PersistentBrowserContext>([
      ["douyin", contextStub()],
      ["xiaohongshu", contextStub()],
    ]);
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: metadataStoreStub(),
      launchPersistentContext: vi.fn(async (profileDirectory) => contexts.get(path.basename(profileDirectory) as Platform)!),
      removeProfileDirectory: vi.fn(async () => undefined),
    });
    await manager.openLogin("douyin");
    await manager.openLogin("xiaohongshu");
    const douyinPage = recoveryPageStub();
    const xiaohongshuPage = recoveryPageStub();
    await manager.retainRecoveryPage("douyin", douyinPage);
    await manager.retainRecoveryPage("xiaohongshu", xiaohongshuPage);

    await manager.clearSession("douyin");
    await manager.closeAll();

    expect(douyinPage.close).toHaveBeenCalledOnce();
    expect(xiaohongshuPage.close).toHaveBeenCalledOnce();
    expect(contexts.get("douyin")?.close).toHaveBeenCalledOnce();
    expect(contexts.get("xiaohongshu")?.close).toHaveBeenCalledOnce();
  });

  it("retains a recovery page and releases its queue when initial focus times out", async () => {
    vi.useFakeTimers();
    try {
      const manager = new SessionManager({
        userDataDirectory: path.join("C:", "radar-data"),
        credentialStore: metadataStoreStub(),
        launchPersistentContext: vi.fn(async () => contextStub()),
      });
      const page = recoveryPageStub();
      const focusGate = deferred<void>();
      page.bringToFront.mockImplementationOnce(() => focusGate.promise);
      let retainOutcome: "pending" | "resolved" | "rejected" = "pending";
      let claimed: unknown = "pending";
      const retaining = manager.retainRecoveryPage("douyin", page).then(
        () => { retainOutcome = "resolved"; },
        () => { retainOutcome = "rejected"; },
      );
      await flushMicrotasks();
      const claiming = manager.claimRecoveryPage("douyin").then((value) => { claimed = value; });

      await vi.advanceTimersByTimeAsync(1_999);
      expect(retainOutcome).toBe("pending");
      expect(claimed).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      const retainAtTimeout = retainOutcome;
      const claimedAtTimeout = claimed;

      focusGate.reject(new Error("late private focus failure"));
      await Promise.all([retaining, claiming]);
      await flushMicrotasks();

      expect(retainAtTimeout).toBe("resolved");
      expect(claimedAtTimeout).toBe(page);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails retained-page focus with a fixed timeout and lets closeAll continue", async () => {
    vi.useFakeTimers();
    try {
      const manager = new SessionManager({
        userDataDirectory: path.join("C:", "radar-data"),
        credentialStore: metadataStoreStub(),
        launchPersistentContext: vi.fn(async () => contextStub()),
      });
      const page = recoveryPageStub();
      await manager.retainRecoveryPage("douyin", page);
      const focusGate = deferred<void>();
      page.bringToFront.mockImplementationOnce(() => focusGate.promise);
      let focusOutcome: unknown = "pending";
      let closeAllSettled = false;
      const focusing = manager.focusRecoveryPage("douyin").then(
        (value) => { focusOutcome = value; },
        (error: unknown) => { focusOutcome = error; },
      );
      await flushMicrotasks();
      const closing = manager.closeAll().then(() => { closeAllSettled = true; });

      await vi.advanceTimersByTimeAsync(1_999);
      expect(focusOutcome).toBe("pending");
      expect(closeAllSettled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      const focusAtTimeout = focusOutcome;
      const closeAllAtTimeout = closeAllSettled;

      focusGate.reject(new Error("late private focus failure"));
      await Promise.all([focusing, closing]);
      await flushMicrotasks();

      expect(focusAtTimeout).toMatchObject({
        name: "SessionPageOperationError",
        code: "page-operation-timeout",
        message: "page-operation-timeout",
      });
      expect(closeAllAtTimeout).toBe(true);
      expect(page.close).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds persistent-profile login navigation and releases clearSession after a late failure", async () => {
    vi.useFakeTimers();
    try {
      const loginGate = deferred<void>();
      const context = contextStub();
      vi.mocked(context.openLoginPage).mockImplementationOnce(() => loginGate.promise);
      const removeProfileDirectory = vi.fn(async () => undefined);
      const manager = new SessionManager({
        userDataDirectory: path.join("C:", "radar-data"),
        credentialStore: metadataStoreStub(),
        launchPersistentContext: vi.fn(async () => context),
        removeProfileDirectory,
        loginOperationTimeoutMs: 25,
      });
      let loginOutcome: unknown = "pending";
      let clearSettled = false;
      const opening = manager.openLogin("xiaohongshu").then(
        (value) => { loginOutcome = value; },
        (error: unknown) => { loginOutcome = error; },
      );
      await flushMicrotasks();
      const clearing = manager.clearSession("xiaohongshu").then(() => { clearSettled = true; });

      await vi.advanceTimersByTimeAsync(24);
      expect(loginOutcome).toBe("pending");
      expect(clearSettled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      const loginAtTimeout = loginOutcome;
      const clearAtTimeout = clearSettled;

      loginGate.reject(new Error("late private navigation failure"));
      await Promise.all([opening, clearing]);
      await flushMicrotasks();

      expect(loginAtTimeout).toMatchObject({
        name: "SessionPageOperationError",
        code: "page-operation-timeout",
        message: "page-operation-timeout",
      });
      expect(clearAtTimeout).toBe(true);
      expect(context.close).toHaveBeenCalledOnce();
      expect(removeProfileDirectory).toHaveBeenCalledWith(
        path.join("C:", "radar-data", "sessions", "xiaohongshu"),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows a normal login page more than two seconds while keeping a fixed thirty-second deadline", async () => {
    vi.useFakeTimers();
    try {
      const loginGate = deferred<void>();
      const context = contextStub();
      vi.mocked(context.openLoginPage).mockImplementationOnce(() => loginGate.promise);
      const manager = new SessionManager({
        userDataDirectory: path.join("C:", "radar-data"),
        credentialStore: metadataStoreStub(),
        launchPersistentContext: vi.fn(async () => context),
        pageOperationTimeoutMs: 1,
      });
      let outcome: unknown = "pending";
      const opening = manager.openLogin("douyin").then(
        (value) => { outcome = value; },
        (error: unknown) => { outcome = error; },
      );
      await flushMicrotasks();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(outcome).toBe("pending");
      await vi.advanceTimersByTimeAsync(27_999);
      expect(outcome).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      expect(outcome).toMatchObject({
        name: "SessionPageOperationError", code: "page-operation-timeout",
      });

      loginGate.reject(new Error("late private navigation failure"));
      await opening;
      await flushMicrotasks();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts a closed login browser so the next retry launches a fresh Edge context", async () => {
    const closedContext = contextStub();
    vi.mocked(closedContext.openLoginPage).mockRejectedValue(new Error("browser closed"));
    const freshContext = contextStub();
    const launchPersistentContext = vi.fn()
      .mockResolvedValueOnce(closedContext)
      .mockResolvedValueOnce(freshContext);
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: metadataStoreStub(),
      launchPersistentContext,
    });

    await expect(manager.openLogin("douyin")).rejects.toMatchObject({
      name: "SessionPageOperationError", code: "page-operation-failed",
    });
    await expect(manager.openLogin("douyin")).resolves.toBe("verification-required");

    expect(closedContext.close).toHaveBeenCalledOnce();
    expect(freshContext.openLoginPage).toHaveBeenCalledWith("https://www.douyin.com/");
    expect(launchPersistentContext).toHaveBeenCalledTimes(2);
  });

  it("bounds persistent-context launch and closes a context that arrives after the deadline", async () => {
    vi.useFakeTimers();
    try {
      const launchGate = deferred<PersistentBrowserContext>();
      const lateContext = contextStub();
      const manager = new SessionManager({
        userDataDirectory: path.join("C:", "radar-data"),
        credentialStore: metadataStoreStub(),
        launchPersistentContext: vi.fn(() => launchGate.promise),
        loginOperationTimeoutMs: 30,
      });
      let outcome: unknown = "pending";
      const opening = manager.openLogin("douyin").then(
        (value) => { outcome = value; },
        (error: unknown) => { outcome = error; },
      );

      await vi.advanceTimersByTimeAsync(30);
      await flushMicrotasks();
      const outcomeAtDeadline = outcome;
      launchGate.resolve(lateContext);
      await opening;
      await flushMicrotasks();

      expect(outcomeAtDeadline).toMatchObject({
        name: "SessionPageOperationError", code: "page-operation-timeout",
      });
      expect(lateContext.close).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks persisted authentication expired when a restarted session is actually requested", async () => {
    const store = metadataStoreStub();
    await store.save({ platform: "douyin", status: "authenticated" });
    const restoredContext = {
      ...contextStub(),
      detectStatus: vi.fn(async () => "verification-required" as const),
    };
    const launchPersistentContext = vi.fn(async () => restoredContext);
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext,
      now: () => new Date("2026-08-16T10:00:00.000Z"),
    });

    await expect(manager.getContext("douyin")).resolves.toBeNull();
    await expect(manager.getStatus("douyin")).resolves.toBe("expired");
    expect(launchPersistentContext).toHaveBeenCalledOnce();
    expect(restoredContext.detectStatus).toHaveBeenCalledWith("douyin");
    expect(store.save).toHaveBeenLastCalledWith({
      platform: "douyin",
      profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"),
      status: "expired",
      lastVerifiedAt: null,
    });
    expect(restoredContext.close).toHaveBeenCalledOnce();
    await expect(manager.getContext("douyin")).resolves.toBeNull();
  });

  it("does not open a visible browser for a passive persisted-status check", async () => {
    const store = metadataStoreStub();
    await store.save({ platform: "douyin", status: "authenticated" });
    const launchPersistentContext = vi.fn(async () => ({
      ...contextStub(),
      detectStatus: vi.fn(async () => "authenticated" as const),
    }));
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext,
    });

    await expect(manager.getStatus("douyin")).resolves.toBe("authenticated");
    expect(launchPersistentContext).not.toHaveBeenCalled();
  });

  it("bounds restored-session status detection and evicts the stuck context", async () => {
    vi.useFakeTimers();
    try {
      const store = metadataStoreStub();
      await store.save({ platform: "douyin", status: "authenticated" });
      const detectionGate = deferred<"authenticated" | "verification-required">();
      const restoredContext = {
        ...contextStub(),
        detectStatus: vi.fn(() => detectionGate.promise),
      };
      const manager = new SessionManager({
        userDataDirectory: path.join("C:", "radar-data"),
        credentialStore: store,
        launchPersistentContext: vi.fn(async () => restoredContext),
        pageOperationTimeoutMs: 35,
      });
      let outcome: unknown = "pending";
      const status = manager.getContext("douyin").then(
        (value) => { outcome = value; },
        (error: unknown) => { outcome = error; },
      );

      await vi.advanceTimersByTimeAsync(35);
      await flushMicrotasks();
      const outcomeAtDeadline = outcome;
      detectionGate.reject(new Error("late private detection failure"));
      await status;
      expect(outcomeAtDeadline).toMatchObject({
        name: "SessionPageOperationError", code: "page-operation-timeout",
      });
      expect(restoredContext.close).toHaveBeenCalledOnce();
      await flushMicrotasks();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes and evicts a restored context when status detection throws", async () => {
    const store = metadataStoreStub();
    await store.save({ platform: "douyin", status: "authenticated" });
    const failedContext = {
      ...contextStub(),
      detectStatus: vi.fn(async () => { throw new Error("browser closed"); }),
    };
    const recoveredContext = {
      ...contextStub(),
      detectStatus: vi.fn(async () => "authenticated" as const),
    };
    const launchPersistentContext = vi.fn()
      .mockResolvedValueOnce(failedContext)
      .mockResolvedValueOnce(recoveredContext);
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext,
    });

    await expect(manager.getContext("douyin")).rejects.toThrow("browser closed");
    expect(failedContext.close).toHaveBeenCalledOnce();
    await expect(manager.getContext("douyin")).resolves.toBe(recoveredContext);
    expect(launchPersistentContext).toHaveBeenCalledTimes(2);
  });

  it("evicts a disconnected verification context so login can reopen the saved profile", async () => {
    const store = metadataStoreStub();
    const disconnectedContext = {
      ...contextStub(),
      detectStatus: vi.fn(async () => { throw new Error("browser closed"); }),
    };
    const recoveredContext = {
      ...contextStub(),
      detectStatus: vi.fn(async () => "authenticated" as const),
    };
    const launchPersistentContext = vi.fn()
      .mockResolvedValueOnce(disconnectedContext)
      .mockResolvedValueOnce(recoveredContext);
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext,
    });

    await manager.openLogin("douyin");
    await expect(manager.getStatus("douyin")).rejects.toThrow("browser closed");
    expect(disconnectedContext.close).toHaveBeenCalledOnce();

    await expect(manager.openLogin("douyin")).resolves.toBe("verification-required");
    await expect(manager.getStatus("douyin")).resolves.toBe("authenticated");
    expect(launchPersistentContext).toHaveBeenCalledTimes(2);
  });

  it("rejects persisted metadata whose profile directory is not the derived platform path", async () => {
    const store = metadataStoreStub();
    store.load.mockResolvedValue({
      platform: "douyin",
      profileDirectory: path.join("C:", "other-profile"),
      status: "authenticated",
      lastVerifiedAt: "2026-08-16T09:00:00.000Z",
    });
    const launchPersistentContext = vi.fn(async () => contextStub());
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext,
    });

    await expect(manager.getStatus("douyin")).resolves.toBe("logged-out");
    expect(launchPersistentContext).not.toHaveBeenCalled();
    expect(store.remove).toHaveBeenCalledWith("douyin");
  });

  it("rejects a non-canonical profile path even when it resolves to the derived directory", async () => {
    const store = metadataStoreStub();
    store.load.mockResolvedValue({
      platform: "douyin",
      profileDirectory: `${path.join("C:", "radar-data", "sessions")}\\temporary\\..\\douyin`,
      status: "authenticated",
      lastVerifiedAt: "2026-08-16T09:00:00.000Z",
    });
    const launchPersistentContext = vi.fn(async () => contextStub());
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext,
    });

    await expect(manager.getStatus("douyin")).resolves.toBe("logged-out");
    expect(launchPersistentContext).not.toHaveBeenCalled();
  });

  it("reopens an authenticated platform context from its persistent profile", async () => {
    const store = metadataStoreStub();
    await store.save({ platform: "douyin", status: "authenticated" });
    const restoredContext = {
      ...contextStub(),
      detectStatus: vi.fn(async () => "authenticated" as const),
    };
    const launchPersistentContext = vi.fn(async () => restoredContext);
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext,
    });

    await expect(manager.getContext("douyin")).resolves.toBe(restoredContext);
    expect(launchPersistentContext).toHaveBeenCalledWith(
      path.join("C:", "radar-data", "sessions", "douyin"),
      { headless: false },
    );
  });

  it("promotes a verification session after the browser reports authentication", async () => {
    const store = metadataStoreStub();
    const context = { ...contextStub(), detectStatus: vi.fn(async () => "authenticated" as const) };
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext: vi.fn(async () => context),
      now: () => new Date("2026-08-16T10:00:00.000Z"),
    });
    await manager.openLogin("douyin");

    expect(store.save).toHaveBeenLastCalledWith({
      platform: "douyin",
      profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"),
      status: "verification-required",
      lastVerifiedAt: null,
    });

    await expect(manager.getStatus("douyin")).resolves.toBe("authenticated");
    expect(store.save).toHaveBeenLastCalledWith({
      platform: "douyin",
      profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"),
      status: "authenticated",
      lastVerifiedAt: "2026-08-16T10:00:00.000Z",
    });
  });

  it("launches every platform in its own visible persistent profile", async () => {
    const launched: Array<{ profileDirectory: string; headless: boolean }> = [];
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: metadataStoreStub(),
      launchPersistentContext: vi.fn(async (profileDirectory, options) => {
        launched.push({ profileDirectory, headless: options.headless });
        return contextStub();
      }),
    });

    await manager.openLogin("douyin");
    await manager.openLogin("xiaohongshu");

    expect(launched).toEqual([
      { profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"), headless: false },
      { profileDirectory: path.join("C:", "radar-data", "sessions", "xiaohongshu"), headless: false },
    ]);
    expect(launched[0]?.profileDirectory).not.toBe(launched[1]?.profileDirectory);
  });

  it("clearing one platform never closes or deletes the other platform session", async () => {
    const contexts = new Map<Platform, PersistentBrowserContext>([
      ["douyin", { ...contextStub(), detectStatus: vi.fn(async () => "authenticated" as const) }],
      ["xiaohongshu", { ...contextStub(), detectStatus: vi.fn(async () => "authenticated" as const) }],
    ]);
    const removedDirectories: string[] = [];
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: metadataStoreStub(),
      launchPersistentContext: vi.fn(async (profileDirectory) => {
        const platform = path.basename(profileDirectory) as Platform;
        return contexts.get(platform)!;
      }),
      removeProfileDirectory: vi.fn(async (profileDirectory) => {
        removedDirectories.push(profileDirectory);
      }),
    });
    await manager.openLogin("douyin");
    await manager.openLogin("xiaohongshu");

    await manager.clearSession("douyin");

    expect(contexts.get("douyin")?.close).toHaveBeenCalledOnce();
    expect(contexts.get("xiaohongshu")?.close).not.toHaveBeenCalled();
    expect(removedDirectories).toEqual([path.join("C:", "radar-data", "sessions", "douyin")]);
    expect(await manager.getContext("douyin")).toBeNull();
    expect(await manager.getContext("xiaohongshu")).toBe(contexts.get("xiaohongshu"));
  });

  it("serializes status promotion before clear so cleared metadata cannot be resurrected", async () => {
    let signalDetectionStarted!: () => void;
    const detectionStarted = new Promise<void>((resolve) => { signalDetectionStarted = resolve; });
    let releaseDetection!: () => void;
    const detectionGate = new Promise<void>((resolve) => { releaseDetection = resolve; });
    const store = metadataStoreStub();
    const context = {
      ...contextStub(),
      detectStatus: vi.fn(async () => {
        signalDetectionStarted();
        await detectionGate;
        return "authenticated" as const;
      }),
    };
    const manager = new SessionManager({
      userDataDirectory: path.join("C:", "radar-data"),
      credentialStore: store,
      launchPersistentContext: vi.fn(async () => context),
      removeProfileDirectory: vi.fn(async () => undefined),
    });
    await manager.openLogin("douyin");

    const status = manager.getStatus("douyin");
    await detectionStarted;
    const clear = manager.clearSession("douyin");
    expect(context.close).not.toHaveBeenCalled();
    releaseDetection();
    await Promise.all([status, clear]);

    await expect(store.load("douyin")).resolves.toBeNull();
  });
});

describe("CredentialStore secret rejection", () => {
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, "utf8"),
    decryptString: (value: Buffer) => value.toString("utf8"),
  };

  it.each([
    { password: "not-allowed" },
    { smsCode: "123456" },
    { cookie: "sessionid=raw-cookie-value; Path=/" },
  ])("rejects credential-like metadata %#", async (unsafeValue) => {
    const store = new CredentialStore({
      filePath: path.join("C:", "radar-data", "account-metadata.bin"),
      safeStorage,
      readFile: vi.fn(async () => Buffer.from("{}")),
      writeFile: vi.fn(async () => undefined),
      removeFile: vi.fn(async () => undefined),
    });

    await expect(store.save(unsafeValue as never)).rejects.toBeInstanceOf(UnsafeCredentialValueError);
  });

  it.each([
    { profileDirectory: path.join("C:", "radar-data", "password=secret") },
    { profileDirectory: path.join("C:", "radar-data", "smsCode=123456") },
    { profileDirectory: "C:\\radar-data\r\nCookie: sessionid=secret" },
    { profileDirectory: "C:\\radar-data\r\nAuthorization: Bearer secret" },
    { profileDirectory: "foo=bar; Path=/" },
    { profileDirectory: "Bearer secret-token" },
    { profileDirectory: "C:\\radar\\sessions\\sessionid=secret" },
    { profileDirectory: "C:\\radar\\Authorization: Basic secret" },
    { lastVerifiedAt: "2026-08-16T10:00:00.000Z\r\nSet-Cookie: sid=secret" },
  ])("rejects secret or header material placed in an allowed field %#", async (patch) => {
    const store = new CredentialStore({
      filePath: path.join("C:", "radar-data", "account-metadata.bin"),
      safeStorage,
      readFile: vi.fn(async () => Buffer.from("{}")),
      writeFile: vi.fn(async () => undefined),
      removeFile: vi.fn(async () => undefined),
    });

    await expect(store.save({
      platform: "douyin",
      profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"),
      status: "authenticated",
      lastVerifiedAt: "2026-08-16T10:00:00.000Z",
      ...patch,
    })).rejects.toBeInstanceOf(UnsafeCredentialValueError);
  });

  it("rejects a non-canonical verification timestamp", async () => {
    const store = new CredentialStore({
      filePath: path.join("C:", "radar-data", "account-metadata.bin"),
      safeStorage,
      readFile: vi.fn(async () => Buffer.from("{}")),
      writeFile: vi.fn(async () => undefined),
      removeFile: vi.fn(async () => undefined),
    });

    await expect(store.save({
      platform: "douyin",
      profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"),
      status: "authenticated",
      lastVerifiedAt: "2026-08-16",
    })).rejects.toBeInstanceOf(UnsafeCredentialValueError);
  });

  it("reports protected storage as unavailable without writing plaintext", async () => {
    const writeFile = vi.fn(async () => undefined);
    const store = new CredentialStore({
      filePath: path.join("C:", "radar-data", "account-metadata.bin"),
      safeStorage: { ...safeStorage, isEncryptionAvailable: () => false },
      readFile: vi.fn(async () => Buffer.from("{}")),
      writeFile,
      removeFile: vi.fn(async () => undefined),
    });

    expect(store.availability).toEqual({ available: false, reason: "safe-storage-unavailable" });
    await expect(store.save({
      platform: "douyin",
      profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"),
      status: "logged-out",
      lastVerifiedAt: null,
    })).resolves.toEqual({ status: "unavailable", reason: "safe-storage-unavailable" });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("physically deletes encrypted metadata even when protected storage is unavailable", async () => {
    const removeFile = vi.fn(async () => undefined);
    const store = new CredentialStore({
      filePath: path.join("C:", "radar-data", "account-metadata.bin"),
      safeStorage: { ...safeStorage, isEncryptionAvailable: () => false },
      readFile: vi.fn(async () => Buffer.from("encrypted")),
      writeFile: vi.fn(async () => undefined),
      removeFile,
    });

    await store.remove("douyin");

    expect(removeFile).toHaveBeenCalledWith(path.join("C:", "radar-data", "account-metadata.bin"));
  });

  it("serializes concurrent platform saves without losing either record", async () => {
    let encryptedContents = Buffer.from("{}");
    let signalFirstWrite!: () => void;
    const firstWriteStarted = new Promise<void>((resolve) => { signalFirstWrite = resolve; });
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((resolve) => { releaseFirstWrite = resolve; });
    let writes = 0;
    const store = new CredentialStore({
      filePath: path.join("C:", "radar-data", "account-metadata.bin"),
      safeStorage,
      readFile: vi.fn(async () => encryptedContents),
      writeFile: vi.fn(async (_filePath, contents) => {
        writes += 1;
        if (writes === 1) {
          signalFirstWrite();
          await firstWriteGate;
        }
        encryptedContents = contents;
      }),
      removeFile: vi.fn(async () => undefined),
    });

    const douyin = store.save({
      platform: "douyin",
      profileDirectory: path.join("C:", "radar-data", "sessions", "douyin"),
      status: "authenticated",
      lastVerifiedAt: "2026-08-16T10:00:00.000Z",
    });
    await firstWriteStarted;
    const xiaohongshu = store.save({
      platform: "xiaohongshu",
      profileDirectory: path.join("C:", "radar-data", "sessions", "xiaohongshu"),
      status: "authenticated",
      lastVerifiedAt: "2026-08-16T10:00:00.000Z",
    });
    await Promise.resolve();
    releaseFirstWrite();
    await Promise.all([douyin, xiaohongshu]);

    expect(JSON.parse(encryptedContents.toString("utf8"))).toMatchObject({
      douyin: { platform: "douyin" },
      xiaohongshu: { platform: "xiaohongshu" },
    });
  });
});
