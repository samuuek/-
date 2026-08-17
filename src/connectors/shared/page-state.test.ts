import { describe, expect, it } from "vitest";
import { detectPageState, hasExplicitUnsupportedPageSignal } from "./page-state";

describe("detectPageState", () => {
  it.each([
    [
      "verification wins over a simultaneous login prompt",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "请登录",
        text: "请登录后继续。请完成验证后才能继续访问。",
      },
      "verification",
    ],
    [
      "a security verification page",
      {
        url: "https://www.xiaohongshu.com/security/verify",
        title: "安全验证",
        text: "安全验证",
      },
      "verification",
    ],
    [
      "an uppercase verification phrase split by repeated spaces",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "VERIFY   YOU ARE HUMAN",
        text: "",
      },
      "verification",
    ],
    [
      "a login phrase split by tab newline and repeated spaces",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "SIGN\tIN\nTO   CONTINUE",
      },
      "logged-out",
    ],
    [
      "an empty-result phrase split across DOM-style whitespace",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "搜索结果",
        text: "NO\n   RESULTS\tFOUND",
      },
      "empty",
    ],
    [
      "an uppercase unsupported phrase split by repeated spaces",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "UNSUPPORTED   PAGE",
        text: "",
      },
      "unsupported",
    ],
    [
      "a Chinese verification phrase split between characters",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "请 \n 完成\t验 证",
      },
      "verification",
    ],
    [
      "a clear logged-out page",
      {
        url: "https://www.douyin.com/login",
        title: "登录",
        text: "请登录后继续浏览",
      },
      "logged-out",
    ],
    [
      "a complete Chinese login prompt: 请登录后继续浏览",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "请登录后继续浏览",
      },
      "logged-out",
    ],
    [
      "a complete Chinese login prompt: 请先登录后继续",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "请先登录后继续",
      },
      "logged-out",
    ],
    [
      "a complete Chinese login prompt: 扫码登录后继续",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "扫码登录后继续",
      },
      "logged-out",
    ],
    [
      "a complete Chinese login prompt: 登录后继续浏览",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "登录后继续浏览",
      },
      "logged-out",
    ],
    [
      "a complete Chinese verification prompt ending in 后继续",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "请完成验证后继续",
      },
      "verification",
    ],
    [
      "a contextual Chinese verification-code challenge",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "请输入验证码后继续访问",
      },
      "verification",
    ],
    [
      "a captcha challenge route marker",
      {
        url: "https://www.xiaohongshu.com/captcha/challenge",
        title: "咖啡搜索结果",
        text: "咖啡 笔记 作者 点赞",
      },
      "verification",
    ],
    [
      "a root captcha system route",
      {
        url: "https://www.douyin.com/captcha",
        title: "搜索结果",
        text: "咖啡 视频 作者 点赞",
      },
      "verification",
    ],
    [
      "a root verify system route",
      {
        url: "https://www.douyin.com/verify",
        title: "搜索结果",
        text: "咖啡 视频 作者 点赞",
      },
      "verification",
    ],
    [
      "a root challenge system route",
      {
        url: "https://www.xiaohongshu.com/challenge",
        title: "搜索结果",
        text: "咖啡 笔记 作者 点赞",
      },
      "verification",
    ],
    [
      "an empty result page",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "搜索结果",
        text: "暂无搜索结果",
      },
      "empty",
    ],
    [
      "an explicit unsupported-page message",
      {
        url: "https://www.douyin.com/unsupported",
        title: "页面升级中",
        text: "当前页面暂不支持，请返回首页。",
      },
      "unsupported",
    ],
    [
      "unsupported wins over an empty-result phrase so collection pauses safely",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "搜索结果",
        text: "暂无搜索结果。当前页面暂不支持，请返回首页。",
      },
      "unsupported",
    ],
    [
      "visible search content",
      {
        url: "https://www.xiaohongshu.com/search_result?keyword=coffee",
        title: "咖啡 搜索结果",
        text: "咖啡探店视频\n作者小雨\n点赞 1200\n评论 55",
      },
      "content",
    ],
    [
      "does not join title and body into a Chinese verification marker",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "安全",
        text: "验证技巧 搜索 视频 作者 点赞 1200",
      },
      "content",
    ],
    [
      "does not join title and body into an unsupported-page marker",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "页面",
        text: "不存在完美方案 搜索 视频 作者",
      },
      "content",
    ],
    [
      "does not classify plural unsupported pages as an unsupported page",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "UNSUPPORTED PAGES EXPLAINED 搜索 视频 作者",
      },
      "content",
    ],
    [
      "does not classify reverify and humanized as a verification page",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "REVERIFY YOU ARE HUMANIZED LANGUAGE 搜索 视频 作者",
      },
      "content",
    ],
    [
      "does not classify a verification-topic continuation as a verification page",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "安全验证后续技巧 搜索 视频 作者",
      },
      "content",
    ],
    [
      "does not classify a verification prompt continuation as a verification page",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "请完成验证后续教程 搜索 视频 作者",
      },
      "content",
    ],
    [
      "does not classify a Chinese verification-code tutorial as a challenge",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "验证码 搜索结果",
        text: "验证码 识别技巧 视频 作者 点赞",
      },
      "content",
    ],
    [
      "does not classify an English captcha tutorial as a challenge",
      {
        url: "https://www.xiaohongshu.com/search_result?keyword=captcha",
        title: "CAPTCHA tutorial search results",
        text: "CAPTCHA recognition tutorial 搜索 笔记 作者 点赞",
      },
      "content",
    ],
    [
      "does not classify a how-to-solve captcha tutorial as a challenge",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "How to solve CAPTCHA tutorial/guide",
        text: "CAPTCHA tips 搜索 视频 作者 点赞",
      },
      "content",
    ],
    [
      "does not classify a captcha search term path as a challenge route",
      {
        url: "https://www.douyin.com/search/captcha",
        title: "CAPTCHA 搜索结果",
        text: "CAPTCHA 视频 作者 点赞",
      },
      "content",
    ],
    [
      "a complete-captcha prompt with system continuation context",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "Complete CAPTCHA to continue",
        text: "",
      },
      "verification",
    ],
    [
      "a captcha-required prompt with system access context",
      {
        url: "https://www.xiaohongshu.com/search_result?keyword=coffee",
        title: "",
        text: "CAPTCHA required to access this page",
      },
      "verification",
    ],
    [
      "normalizes full-width captcha text without losing tutorial context",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "ＣＡＰＴＣＨＡ教程 搜索结果",
        text: "视频 作者 点赞",
      },
      "content",
    ],
    [
      "does not join title and body into a verification-code challenge",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "请输入验证",
        text: "码后继续 搜索 视频 作者",
      },
      "content",
    ],
    [
      "keeps captcha token boundaries inside ordinary words",
      {
        url: "https://www.douyin.com/search/coffee",
        title: "",
        text: "SCAPTCHA tutorial 搜索 视频 作者",
      },
      "content",
    ],
    [
      "an unrecognized page with no conservative content signal",
      {
        url: "https://example.invalid/unknown",
        title: "Something happened",
        text: "Unexpected response body",
      },
      "unsupported",
    ],
  ] as const)("returns %s", (_caseName, input, expected) => {
    expect(detectPageState(input)).toBe(expected);
  });

  it("treats malformed page signals as unsupported instead of assuming content", () => {
    expect(detectPageState({ url: null, title: undefined, text: 42 } as never)).toBe("unsupported");
  });

  it.each([
    ["title/body split Chinese phrase", "页面", "不存在完美方案 搜索 视频 作者"],
    ["plural English phrase", "", "UNSUPPORTED PAGES EXPLAINED 搜索 视频 作者"],
  ])("does not treat %s as an explicit unsupported-page signal", (_caseName, title, text) => {
    expect(hasExplicitUnsupportedPageSignal({ title, text })).toBe(false);
  });
});
