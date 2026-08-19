const CALLBACK_PROTOCOL = "video-inspiration-radar:";
const CALLBACK_HOSTNAME = "oauth";
const CALLBACK_PATHNAME = "/callback";
const CALLBACK_PREFIX = "video-inspiration-radar://oauth/callback";
const ASCII_CONTROL = /[\x00-\x1f\x7f]/;

function hasExactRawCallbackShape(argument: string): boolean {
  if (argument.trim() !== argument || ASCII_CONTROL.test(argument) || argument.includes("#")) {
    return false;
  }
  const questionMark = argument.indexOf("?");
  if (
    questionMark !== CALLBACK_PREFIX.length
    || questionMark !== argument.lastIndexOf("?")
    || !argument.startsWith(`${CALLBACK_PREFIX}?`)
  ) {
    return false;
  }
  const components = argument.slice(questionMark + 1).split("&");
  return (components.length === 2 || components.length === 3)
    && components.every((component) => component.length > 0);
}

function isExactOAuthCallback(argument: string): boolean {
  if (!hasExactRawCallbackShape(argument)) return false;
  let url: URL;
  try {
    url = new URL(argument);
  } catch {
    return false;
  }

  const keys = [...url.searchParams.keys()];
  const issuerCount = url.searchParams.getAll("iss").length;
  return url.protocol === CALLBACK_PROTOCOL
    && url.hostname === CALLBACK_HOSTNAME
    && url.pathname === CALLBACK_PATHNAME
    && url.username === ""
    && url.password === ""
    && url.port === ""
    && url.hash === ""
    && (keys.length === 2 || keys.length === 3)
    && keys.every((key) => key === "code" || key === "state" || key === "iss")
    && url.searchParams.getAll("code").length === 1
    && url.searchParams.getAll("state").length === 1
    && issuerCount <= 1
    && url.searchParams.get("code") !== ""
    && url.searchParams.get("state") !== ""
    && (issuerCount === 0 || url.searchParams.get("iss") !== "");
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
