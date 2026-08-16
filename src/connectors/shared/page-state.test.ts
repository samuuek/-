import { describe, expect, it } from "vitest";
import { detectPageState } from "./page-state";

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
});
