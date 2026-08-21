import { rm } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "playwright";
import type { Platform } from "../../src/domain/video";
import type {
  AccountStatus,
  SessionMetadata,
  SessionMetadataStore,
} from "../security/credential-store";
import { closeConnectorPage } from "../../src/connectors/shared/page-lifecycle";
export type { AccountStatus } from "../security/credential-store";

const DEFAULT_PAGE_OPERATION_TIMEOUT_MS = 2_000;
const DEFAULT_LOGIN_OPERATION_TIMEOUT_MS = 30_000;

const loginUrls: Record<Platform, string> = {
  douyin: "https://www.douyin.com/",
  xiaohongshu: "https://www.xiaohongshu.com/",
};

export interface PersistentBrowserContext {
  close(): Promise<void>;
  openLoginPage(url: string): Promise<void>;
  detectStatus?(platform: Platform): Promise<"authenticated" | "verification-required">;
  newPage?(): Promise<Page>;
}

export type RecoveryPage = Pick<Page, "bringToFront" | "close" | "isClosed">;
export type RecoveryWindowResult = "focused" | "opened-login";
export type RecoveryPageOwner = "search" | "trending";
export type RecoveryExpectedRoute = "search" | "trending";
export interface RecoveryPageOptions {
  owner: RecoveryPageOwner;
  expectedRoute: RecoveryExpectedRoute;
}
interface RecoveryPageEntry extends RecoveryPageOptions {
  page: RecoveryPage;
}
export type SessionPageOperationCode = "page-operation-failed" | "page-operation-timeout";

export class SessionPageOperationError extends Error {
  readonly name = "SessionPageOperationError";

  constructor(readonly code: SessionPageOperationCode) {
    super(code);
  }
}

export interface PersistentContextLaunchOptions {
  headless: false;
}

export type PersistentContextLauncher = (
  profileDirectory: string,
  options: PersistentContextLaunchOptions,
) => Promise<PersistentBrowserContext>;

export function createPlaywrightPersistentContextLauncher(
  browser: Pick<typeof chromium, "launchPersistentContext">,
): PersistentContextLauncher {
  return async (profileDirectory, options) => {
    const context = await browser.launchPersistentContext(profileDirectory, {
      headless: options.headless,
      channel: "msedge",
    });
    return {
      close: () => context.close(),
      openLoginPage: async (url) => {
        const page = context.pages()[0] ?? await context.newPage();
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.bringToFront();
      },
      detectStatus: async (platform) => {
        const cookies = await context.cookies(loginUrls[platform]);
        const authenticatedCookieNames = platform === "douyin"
          ? new Set(["sessionid", "sessionid_ss"])
          : new Set(["web_session"]);
        return cookies.some((cookie) => authenticatedCookieNames.has(cookie.name) && cookie.value.length > 0)
          ? "authenticated"
          : "verification-required";
      },
      newPage: async () => {
        const blankPages = context.pages().filter((page) => !page.isClosed() && page.url() === "about:blank");
        const reusablePage = blankPages[0];
        if (reusablePage === undefined) return context.newPage();
        await Promise.all(blankPages.slice(1).map(async (page) => {
          await closeConnectorPage(page).catch(() => undefined);
        }));
        return reusablePage;
      },
    };
  };
}

export const launchPlaywrightPersistentContext = createPlaywrightPersistentContextLauncher(chromium);

interface SessionManagerOptions {
  userDataDirectory: string;
  credentialStore: SessionMetadataStore;
  launchPersistentContext: PersistentContextLauncher;
  removeProfileDirectory?: (profileDirectory: string) => Promise<void>;
  pageOperationTimeoutMs?: number;
  loginOperationTimeoutMs?: number;
  now?: () => Date;
}

function operationTimeoutMs(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value !== undefined && value >= 0
    ? value
    : fallback;
}

export class SessionManager {
  private readonly contexts = new Map<Platform, PersistentBrowserContext>();
  private readonly recoveryPages = new Map<string, RecoveryPageEntry>();
  private readonly operationTails = new Map<Platform, Promise<void>>();
  private readonly removeProfileDirectory: (profileDirectory: string) => Promise<void>;
  private readonly pageOperationTimeoutMs: number;
  private readonly loginOperationTimeoutMs: number;
  private readonly now: () => Date;

  constructor(private readonly options: SessionManagerOptions) {
    this.removeProfileDirectory = options.removeProfileDirectory ?? (async (profileDirectory) => {
      await rm(profileDirectory, { recursive: true, force: true });
    });
    this.pageOperationTimeoutMs = operationTimeoutMs(
      options.pageOperationTimeoutMs,
      DEFAULT_PAGE_OPERATION_TIMEOUT_MS,
    );
    this.loginOperationTimeoutMs = operationTimeoutMs(
      options.loginOperationTimeoutMs,
      DEFAULT_LOGIN_OPERATION_TIMEOUT_MS,
    );
    this.now = options.now ?? (() => new Date());
  }

  async openLogin(platform: Platform): Promise<AccountStatus> {
    return this.enqueuePlatformOperation(platform, () => this.openLoginUnlocked(platform));
  }

  async getStatus(platform: Platform): Promise<AccountStatus> {
    return this.enqueuePlatformOperation(platform, () => this.getStatusUnlocked(platform));
  }

  async getContext(platform: Platform): Promise<PersistentBrowserContext | null> {
    return this.enqueuePlatformOperation(platform, () => this.getContextUnlocked(platform));
  }

  async clearSession(platform: Platform): Promise<void> {
    await this.enqueuePlatformOperation(platform, () => this.clearSessionUnlocked(platform));
  }

  async retainRecoveryPage(
    platform: Platform,
    page: RecoveryPage,
    recovery: RecoveryPageOptions = { owner: "search", expectedRoute: "search" },
  ): Promise<void> {
    await this.enqueuePlatformOperation(platform, async () => {
      const key = this.recoveryPageKey(platform, recovery.owner);
      const previous = this.recoveryPages.get(key);
      if (previous !== undefined && previous.page !== page) {
        await closeConnectorPage(previous.page).catch(() => undefined);
      }
      this.recoveryPages.set(key, { page, ...recovery });
      await this.runPageOperation(() => page.bringToFront()).catch(() => undefined);
    });
  }

  async focusRecoveryPage(
    platform: Platform,
    recovery: RecoveryPageOptions = { owner: "search", expectedRoute: "search" },
  ): Promise<RecoveryWindowResult> {
    return this.enqueuePlatformOperation(platform, async () => {
      const key = this.recoveryPageKey(platform, recovery.owner);
      const entry = this.recoveryPages.get(key);
      if (entry !== undefined && entry.expectedRoute === recovery.expectedRoute && !entry.page.isClosed()) {
        await this.runPageOperation(() => entry.page.bringToFront());
        return "focused";
      }
      if (entry !== undefined && entry.page.isClosed()) this.recoveryPages.delete(key);
      await this.openLoginUnlocked(platform);
      return "opened-login";
    });
  }

  async claimRecoveryPage(
    platform: Platform,
    recovery: RecoveryPageOptions = { owner: "search", expectedRoute: "search" },
  ): Promise<RecoveryPage | null> {
    return this.enqueuePlatformOperation(platform, async () => {
      const key = this.recoveryPageKey(platform, recovery.owner);
      const entry = this.recoveryPages.get(key);
      if (entry === undefined || entry.expectedRoute !== recovery.expectedRoute) return null;
      this.recoveryPages.delete(key);
      if (entry.page.isClosed()) return null;
      return entry.page;
    });
  }

  async closeAll(): Promise<void> {
    await Promise.all((["douyin", "xiaohongshu"] as const).map((platform) => (
      this.enqueuePlatformOperation(platform, async () => {
        await this.closeRecoveryPages(platform);
        const context = this.contexts.get(platform);
        this.contexts.delete(platform);
        if (context !== undefined) await closeConnectorPage(context).catch(() => undefined);
      })
    )));
  }

  private async openLoginUnlocked(platform: Platform): Promise<AccountStatus> {
    const profileDirectory = this.profileDirectory(platform);
    let context = this.contexts.get(platform);
    if (context === undefined) {
      context = await this.launchContext(profileDirectory);
      this.contexts.set(platform, context);
    }
    try {
      await this.runPageOperation(
        () => context.openLoginPage(loginUrls[platform]),
        false,
        this.loginOperationTimeoutMs,
      );
    } catch (error) {
      await this.discardContext(platform, context).catch(() => undefined);
      throw error;
    }
    const status: AccountStatus = "verification-required";
    await this.options.credentialStore.save({
      platform,
      profileDirectory,
      status,
      lastVerifiedAt: null,
    });
    return status;
  }

  private async getStatusUnlocked(platform: Platform): Promise<AccountStatus> {
    const metadata = await this.options.credentialStore.load(platform);
    if (metadata !== null && (
      metadata.platform !== platform
      || metadata.profileDirectory !== this.profileDirectory(platform)
    )) {
      await this.options.credentialStore.remove(platform);
      return "logged-out";
    }
    const currentStatus = metadata?.status ?? "logged-out";
    const context = this.contexts.get(platform);
    if (context === undefined) return currentStatus;
    let detected: "authenticated" | "verification-required" | undefined;
    try {
      detected = context?.detectStatus === undefined
        ? undefined
        : await this.runPageOperation(() => context!.detectStatus!(platform), true);
    } catch (error) {
      if (context !== undefined) {
        try {
          await this.discardContext(platform, context);
        } catch {
          // Preserve the detection failure while still evicting the unusable context.
        }
      }
      throw error;
    }
    if (currentStatus === "authenticated" && detected === undefined) {
      await this.saveStatus(platform, "expired");
      return "expired";
    }
    if (detected === undefined) return currentStatus;
    const status: AccountStatus = detected === "authenticated"
      ? "authenticated"
      : currentStatus === "authenticated"
        ? "expired"
        : currentStatus;
    if (status !== currentStatus) {
      await this.saveStatus(platform, status);
    }
    return status;
  }

  private async getContextUnlocked(platform: Platform): Promise<PersistentBrowserContext | null> {
    if (await this.getStatusUnlocked(platform) !== "authenticated") return null;
    const current = this.contexts.get(platform);
    if (current !== undefined) return current;

    const context = await this.launchContext(this.profileDirectory(platform));
    this.contexts.set(platform, context);
    try {
      const detected = context.detectStatus === undefined
        ? undefined
        : await this.runPageOperation(() => context.detectStatus!(platform), true);
      if (detected === "authenticated") return context;
      await this.saveStatus(platform, "expired");
      await this.discardContext(platform, context).catch(() => undefined);
      return null;
    } catch (error) {
      await this.discardContext(platform, context).catch(() => undefined);
      throw error;
    }
  }

  private async clearSessionUnlocked(platform: Platform): Promise<void> {
    await this.closeRecoveryPages(platform);
    const context = this.contexts.get(platform);
    if (context !== undefined) {
      this.contexts.delete(platform);
      await closeConnectorPage(context).catch(() => undefined);
    }
    await this.removeProfileDirectory(this.profileDirectory(platform));
    await this.options.credentialStore.remove(platform);
  }

  private async saveStatus(platform: Platform, status: AccountStatus): Promise<void> {
    await this.options.credentialStore.save({
      platform,
      profileDirectory: this.profileDirectory(platform),
      status,
      lastVerifiedAt: status === "authenticated" ? this.now().toISOString() : null,
    });
  }

  private async discardContext(platform: Platform, context: PersistentBrowserContext): Promise<void> {
    if (this.contexts.get(platform) === context) this.contexts.delete(platform);
    await closeConnectorPage(context);
  }

  private async launchContext(profileDirectory: string): Promise<PersistentBrowserContext> {
    const pending = Promise.resolve().then(() => (
      this.options.launchPersistentContext(profileDirectory, { headless: false })
    ));
    let abandoned = false;
    void pending.then(
      (context) => {
        if (abandoned) void closeConnectorPage(context).catch(() => undefined);
      },
      () => undefined,
    );
    try {
      return await this.runPageOperation(() => pending, true, this.loginOperationTimeoutMs);
    } catch (error) {
      abandoned = true;
      throw error;
    }
  }

  private runPageOperation<T>(
    operation: () => PromiseLike<T>,
    preserveFailure = false,
    timeoutMs = this.pageOperationTimeoutMs,
  ): Promise<T> {
    const pending = Promise.resolve().then(operation);
    return new Promise<T>((resolve, reject) => {
      let completed = false;
      const complete = (settle: () => void) => {
        if (completed) return;
        completed = true;
        clearTimeout(timeout);
        settle();
      };
      const timeout = setTimeout(
        () => complete(() => reject(new SessionPageOperationError("page-operation-timeout"))),
        timeoutMs,
      );
      void pending.then(
        (value) => complete(() => resolve(value)),
        (error: unknown) => complete(() => reject(
          preserveFailure ? error : new SessionPageOperationError("page-operation-failed"),
        )),
      );
    });
  }

  private enqueuePlatformOperation<T>(platform: Platform, operation: () => Promise<T>): Promise<T> {
    const previous = this.operationTails.get(platform) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tail = result.then(() => undefined, () => undefined);
    this.operationTails.set(platform, tail);
    void tail.then(() => {
      if (this.operationTails.get(platform) === tail) this.operationTails.delete(platform);
    });
    return result;
  }

  private profileDirectory(platform: Platform): SessionMetadata["profileDirectory"] {
    return path.join(this.options.userDataDirectory, "sessions", platform);
  }

  private recoveryPageKey(platform: Platform, owner: RecoveryPageOwner): string {
    return `${platform}:${owner}`;
  }

  private async closeRecoveryPages(platform: Platform): Promise<void> {
    const entries = (["search", "trending"] as const)
      .map((owner) => this.recoveryPages.get(this.recoveryPageKey(platform, owner)))
      .filter((entry): entry is RecoveryPageEntry => entry !== undefined);
    for (const owner of ["search", "trending"] as const) {
      this.recoveryPages.delete(this.recoveryPageKey(platform, owner));
    }
    await Promise.all(entries.map((entry) => closeConnectorPage(entry.page).catch(() => undefined)));
  }
}
