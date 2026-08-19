import { extractOAuthCallback } from "./oauth-callback-router";

interface CloudAccountServiceRuntime {
  initialize(): Promise<unknown>;
  handleCallback(rawUrl: string): Promise<unknown>;
  shutdown(): Promise<void>;
}

interface CloudAccountRuntimeOptions {
  service: CloudAccountServiceRuntime;
  focusWindow(): void;
}

export interface CloudAccountRuntime {
  initialize(): Promise<void>;
  routeSecondInstance(argv: readonly string[]): void;
  shutdown(): Promise<void>;
}

function consumeFailure(operation: () => Promise<unknown>): Promise<void> {
  try {
    return operation().then(() => undefined, () => undefined);
  } catch {
    return Promise.resolve();
  }
}

export function createCloudAccountRuntime(options: CloudAccountRuntimeOptions): CloudAccountRuntime {
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;

  return {
    async initialize(): Promise<void> {
      await options.service.initialize();
    },

    routeSecondInstance(argv: readonly string[]): void {
      if (shuttingDown) return;
      const callback = extractOAuthCallback(argv);
      if (callback !== null) {
        void consumeFailure(() => options.service.handleCallback(callback));
      }
      options.focusWindow();
    },

    shutdown(): Promise<void> {
      if (shutdownPromise !== null) return shutdownPromise;
      shuttingDown = true;
      shutdownPromise = consumeFailure(() => options.service.shutdown());
      return shutdownPromise;
    },
  };
}
