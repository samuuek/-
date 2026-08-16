import { rm } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import type { Platform } from "../../src/domain/video";
import type {
  AccountStatus,
  SessionMetadata,
  SessionMetadataStore,
} from "../security/credential-store";
export type { AccountStatus } from "../security/credential-store";

const loginUrls: Record<Platform, string> = {
  douyin: "https://www.douyin.com/",
  xiaohongshu: "https://www.xiaohongshu.com/",
};

export interface PersistentBrowserContext {
  close(): Promise<void>;
  openLoginPage(url: string): Promise<void>;
  detectStatus?(platform: Platform): Promise<"authenticated" | "verification-required">;
}

export interface PersistentContextLaunchOptions {
  headless: false;
}

export type PersistentContextLauncher = (
  profileDirectory: string,
  options: PersistentContextLaunchOptions,
) => Promise<PersistentBrowserContext>;

export const launchPlaywrightPersistentContext: PersistentContextLauncher = async (profileDirectory, options) => {
  const context = await chromium.launchPersistentContext(profileDirectory, { headless: options.headless });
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
  };
};

interface SessionManagerOptions {
  userDataDirectory: string;
  credentialStore: SessionMetadataStore;
  launchPersistentContext: PersistentContextLauncher;
  removeProfileDirectory?: (profileDirectory: string) => Promise<void>;
  now?: () => Date;
}

export class SessionManager {
  private readonly contexts = new Map<Platform, PersistentBrowserContext>();
  private readonly removeProfileDirectory: (profileDirectory: string) => Promise<void>;
  private readonly now: () => Date;

  constructor(private readonly options: SessionManagerOptions) {
    this.removeProfileDirectory = options.removeProfileDirectory ?? (async (profileDirectory) => {
      await rm(profileDirectory, { recursive: true, force: true });
    });
    this.now = options.now ?? (() => new Date());
  }

  async openLogin(platform: Platform): Promise<AccountStatus> {
    const profileDirectory = this.profileDirectory(platform);
    let context = this.contexts.get(platform);
    if (context === undefined) {
      context = await this.options.launchPersistentContext(profileDirectory, { headless: false });
      this.contexts.set(platform, context);
    }
    await context.openLoginPage(loginUrls[platform]);
    const status: AccountStatus = "verification-required";
    await this.options.credentialStore.save({
      platform,
      profileDirectory,
      status,
      lastVerifiedAt: this.now().toISOString(),
    });
    return status;
  }

  async getStatus(platform: Platform): Promise<AccountStatus> {
    const metadata = await this.options.credentialStore.load(platform);
    const currentStatus = metadata?.status ?? "logged-out";
    const detected = await this.contexts.get(platform)?.detectStatus?.(platform);
    if (detected === undefined) return currentStatus;
    const status: AccountStatus = detected === "authenticated"
      ? "authenticated"
      : currentStatus === "authenticated"
        ? "expired"
        : currentStatus;
    if (status !== currentStatus) {
      await this.options.credentialStore.save({
        platform,
        profileDirectory: this.profileDirectory(platform),
        status,
        lastVerifiedAt: this.now().toISOString(),
      });
    }
    return status;
  }

  async getContext(platform: Platform): Promise<PersistentBrowserContext | null> {
    const existing = this.contexts.get(platform);
    if (existing !== undefined) return existing;
    if (await this.getStatus(platform) !== "authenticated") return null;
    const context = await this.options.launchPersistentContext(this.profileDirectory(platform), { headless: false });
    this.contexts.set(platform, context);
    return context;
  }

  async clearSession(platform: Platform): Promise<void> {
    const context = this.contexts.get(platform);
    if (context !== undefined) {
      await context.close();
      this.contexts.delete(platform);
    }
    await this.removeProfileDirectory(this.profileDirectory(platform));
    await this.options.credentialStore.remove(platform);
  }

  private profileDirectory(platform: Platform): SessionMetadata["profileDirectory"] {
    return path.join(this.options.userDataDirectory, "sessions", platform);
  }
}
