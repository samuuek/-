export type PageState = "content" | "logged-out" | "verification" | "empty" | "unsupported";

export interface PageStateInput {
  url: string;
  title: string;
  text: string;
}

function searchableText(input: PageStateInput): string {
  return `${input.title}\n${input.text}`.toLowerCase();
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
  const text = searchableText(input);
  const path = pathname(input.url);

  // Safety states take precedence so a mixed page never causes more automation.
  if (
    /请完成验证|安全验证|验证码|captcha|verify you are human|human verification/.test(text)
    || /(?:^|\/)(?:captcha|verify|verification|security)(?:\/|$)/.test(path)
  ) {
    return "verification";
  }

  if (
    /请(?:先)?登录|扫码登录|登录后(?:继续|查看|浏览|使用)|sign in to continue|log in to continue/.test(text)
    || /(?:^|\/)(?:login|signin|sign-in)(?:\/|$)/.test(path)
  ) {
    return "logged-out";
  }

  if (/暂不支持|页面(?:不存在|已升级)|unsupported page|page not supported/.test(text)) {
    return "unsupported";
  }

  if (/暂无(?:搜索)?结果|未找到(?:相关)?(?:内容|结果)|没有找到(?:相关)?(?:内容|结果)|no results found|nothing found/.test(text)) {
    return "empty";
  }

  const hasSearchContext = /搜索|search/.test(text);
  const hasVisibleRecordField = /视频|笔记|作者|点赞|评论|收藏|发布/.test(text);
  if (isPlatformUrl(input.url) && hasSearchContext && hasVisibleRecordField) {
    return "content";
  }

  return "unsupported";
}
