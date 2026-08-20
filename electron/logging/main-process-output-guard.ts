interface ErrorEventSource {
  on(event: "error", listener: (error: unknown) => void): unknown;
}

export interface MainProcessOutputGuardOptions {
  stdout?: ErrorEventSource;
  stderr?: ErrorEventSource;
}

function isBrokenPipe(error: unknown): boolean {
  return error !== null
    && typeof error === "object"
    && "code" in error
    && (error as { code?: unknown }).code === "EPIPE";
}

export function installMainProcessOutputGuards(
  options: MainProcessOutputGuardOptions = {},
): void {
  const onError = (error: unknown) => {
    if (!isBrokenPipe(error)) throw error;
  };
  (options.stdout ?? process.stdout).on("error", onError);
  (options.stderr ?? process.stderr).on("error", onError);
}
