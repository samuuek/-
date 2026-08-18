import { describe, expect, it } from "vitest";

import { extractOAuthCallback } from "./oauth-callback-router";

const callback = "video-inspiration-radar://oauth/callback?code=authorization-code&state=transaction-state";

describe("extractOAuthCallback", () => {
  it("returns the only complete exact callback argument", () => {
    expect(extractOAuthCallback(["video-inspiration-radar.exe", callback])).toBe(callback);
  });

  it.each([
    [[]],
    [["video-inspiration-radar.exe", "--settings"]],
    [[callback, callback]],
    [[callback, "video-inspiration-radar://oauth/callback?code=other&state=other"]],
  ])("rejects zero or multiple callback arguments: %j", (argv) => {
    expect(extractOAuthCallback(argv)).toBeNull();
  });

  it.each([
    "video-inspiration-radarx://oauth/callback?code=c&state=s",
    "video-inspiration-radar://oauth/callback%2Fextra?code=c&state=s",
    "video-inspiration-radar://oauth%2Fcallback?code=c&state=s",
    "video-inspiration-radar://user:password@oauth/callback?code=c&state=s",
    "video-inspiration-radar://oauth:443/callback?code=c&state=s",
    "video-inspiration-radar://wrong/callback?code=c&state=s",
    "video-inspiration-radar://oauth/wrong?code=c&state=s",
    "video-inspiration-radar://oauth/callback/extra?code=c&state=s",
    "video-inspiration-radar://oauth/callback?code=c&state=s#fragment",
    "video-inspiration-radar://oauth/callback?state=s",
    "video-inspiration-radar://oauth/callback?code=c",
    "video-inspiration-radar://oauth/callback?code=&state=s",
    "video-inspiration-radar://oauth/callback?code=c&state=",
    "video-inspiration-radar://oauth/callback?code=c&code=d&state=s",
    "video-inspiration-radar://oauth/callback?code=c&state=s&state=t",
    "video-inspiration-radar://oauth/callback?code=c&state=s&extra=value",
    `--callback=${callback}`,
    `prefix${callback}`,
  ])("rejects a malformed, lookalike, or embedded callback without reflecting it: %s", (argument) => {
    expect(extractOAuthCallback([argument])).toBeNull();
  });
});
