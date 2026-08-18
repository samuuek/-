const CALLBACK_PROTOCOL = "video-inspiration-radar:";
const CALLBACK_HOSTNAME = "oauth";
const CALLBACK_PATHNAME = "/callback";

function isExactOAuthCallback(argument: string): boolean {
  let url: URL;
  try {
    url = new URL(argument);
  } catch {
    return false;
  }

  const keys = [...url.searchParams.keys()];
  return url.protocol === CALLBACK_PROTOCOL
    && url.hostname === CALLBACK_HOSTNAME
    && url.pathname === CALLBACK_PATHNAME
    && url.username === ""
    && url.password === ""
    && url.port === ""
    && url.hash === ""
    && keys.length === 2
    && url.searchParams.getAll("code").length === 1
    && url.searchParams.getAll("state").length === 1
    && url.searchParams.get("code") !== ""
    && url.searchParams.get("state") !== "";
}

export function extractOAuthCallback(argv: readonly string[]): string | null {
  let callback: string | null = null;
  for (const argument of argv) {
    if (!isExactOAuthCallback(argument)) continue;
    if (callback !== null) return null;
    callback = argument;
  }
  return callback;
}
