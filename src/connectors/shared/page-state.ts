export type PageState = "content" | "logged-out" | "verification" | "empty" | "unsupported";

export interface PageStateInput {
  url: string;
  title: string;
  text: string;
}

const TOKEN_START = "(?:^|[^\\p{L}\\p{N}_])";
const TOKEN_END = "(?:$|[^\\p{L}\\p{N}_])";
const SYSTEM_CONTINUATION = "(?:(?:才\\s*能\\s*)?继\\s*续(?:\\s*(?:浏\\s*览|访\\s*问))?|查\\s*看|浏\\s*览|使\\s*用)";
const CHINESE_VERIFICATION_CODE_SIGNAL = `(?:请\\s*(?:输\\s*入|填\\s*写)\\s*验\\s*证\\s*码(?:\\s*后\\s*${SYSTEM_CONTINUATION})?|验\\s*证\\s*码\\s*(?:错\\s*误|已\\s*过\\s*期))`;
const CHINESE_VERIFICATION_SIGNAL = `(?:(?:请\\s*完\\s*成\\s*验\\s*证|安\\s*全\\s*验\\s*证)(?:\\s*后\\s*${SYSTEM_CONTINUATION})?|${CHINESE_VERIFICATION_CODE_SIGNAL})`;
const CHINESE_LOGIN_SIGNAL = `(?:请\\s*(?:先\\s*)?登\\s*录|扫\\s*码\\s*登\\s*录|登\\s*录)\\s*后\\s*${SYSTEM_CONTINUATION}`;
const ENGLISH_SYSTEM_CONTINUATION = `to\\s+(?:continue|proceed|access(?:\\s+(?:this\\s+)?(?:page|site|content))?)`;
const ENGLISH_CAPTCHA_CONTEXT = `(?:challenge|(?:is\\s+)?required|${ENGLISH_SYSTEM_CONTINUATION})`;
const ENGLISH_CAPTCHA_SIGNAL = `(?:(?:complete|solve|enter)\\s+(?:the\\s+)?captcha\\s+${ENGLISH_CAPTCHA_CONTEXT}|captcha\\s+(?:challenge|(?:is\\s+)?required))`;

const VERIFICATION_SIGNAL = new RegExp(
  `${TOKEN_START}(?:${CHINESE_VERIFICATION_SIGNAL}|${ENGLISH_CAPTCHA_SIGNAL}|verify\\s+you\\s+are\\s+human|human\\s+verification)${TOKEN_END}`,
  "u",
);
const LOGGED_OUT_SIGNAL = new RegExp(
  `${TOKEN_START}(?:${CHINESE_LOGIN_SIGNAL}|sign\\s+in\\s+to\\s+continue|log\\s+in\\s+to\\s+continue)${TOKEN_END}`,
  "u",
);
const EXPLICIT_UNSUPPORTED_SIGNAL = new RegExp(
  `${TOKEN_START}(?:(?:当\\s*前\\s*)?页\\s*面\\s*(?:不\\s*存\\s*在|已\\s*升\\s*级|暂\\s*不\\s*支\\s*持)|暂\\s*不\\s*支\\s*持|unsupported\\s+page|page\\s+not\\s+supported)${TOKEN_END}`,
  "u",
);
const EMPTY_SIGNAL = new RegExp(
  `${TOKEN_START}(?:暂\\s*无\\s*(?:搜\\s*索\\s*)?结\\s*果|未\\s*找\\s*到\\s*(?:相\\s*关\\s*)?(?:内\\s*容|结\\s*果)|没\\s*有\\s*找\\s*到\\s*(?:相\\s*关\\s*)?(?:内\\s*容|结\\s*果)|no\\s+results\\s+found|nothing\\s+found)${TOKEN_END}`,
  "u",
);
const VERIFICATION_PATH_SIGNAL = /^\/(?:captcha|verify|verification|challenge|security)(?:\/|$)/;

function normalizeSignalText(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase()
    : "";
}

function fieldTexts(input: Pick<PageStateInput, "title" | "text">): string[] {
  return [normalizeSignalText(input.title), normalizeSignalText(input.text)];
}

function hasSignal(
  signal: RegExp,
  input: Pick<PageStateInput, "title" | "text">,
): boolean {
  return fieldTexts(input).some((field) => signal.test(field));
}

export function hasExplicitUnsupportedPageSignal(
  input: Pick<PageStateInput, "title" | "text">,
): boolean {
  return hasSignal(EXPLICIT_UNSUPPORTED_SIGNAL, input);
}

export function hasVerificationPageSignal(input: PageStateInput): boolean {
  return hasSignal(VERIFICATION_SIGNAL, input) || VERIFICATION_PATH_SIGNAL.test(pathname(input.url));
}

export function hasLoggedOutPageSignal(input: PageStateInput): boolean {
  return hasSignal(LOGGED_OUT_SIGNAL, input) || /(?:^|\/)(?:login|signin|sign-in)(?:\/|$)/.test(pathname(input.url));
}

export function hasEmptyPageSignal(input: Pick<PageStateInput, "title" | "text">): boolean {
  return hasSignal(EMPTY_SIGNAL, input);
}

function pathname(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
}

function isPlatformUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === "douyin.com"
      || hostname.endsWith(".douyin.com")
      || hostname === "xiaohongshu.com"
      || hostname.endsWith(".xiaohongshu.com");
  } catch {
    return false;
  }
}

export function detectPageState(input: PageStateInput): PageState {
  const fields = fieldTexts(input);
  const text = fields.join("\n");

  // Safety states take precedence so a mixed page never causes more automation.
  if (hasVerificationPageSignal(input)) {
    return "verification";
  }

  if (hasLoggedOutPageSignal(input)) {
    return "logged-out";
  }

  if (hasExplicitUnsupportedPageSignal(input)) {
    return "unsupported";
  }

  if (hasEmptyPageSignal(input)) {
    return "empty";
  }

  const hasSearchContext = /搜\s*索|search/.test(text);
  const hasVisibleRecordField = /视\s*频|笔\s*记|作\s*者|点\s*赞|评\s*论|收\s*藏|发\s*布/.test(text);
  if (isPlatformUrl(input.url) && hasSearchContext && hasVisibleRecordField) {
    return "content";
  }

  return "unsupported";
}
