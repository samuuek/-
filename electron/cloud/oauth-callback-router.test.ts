import { describe, expect, it } from "vitest";

import { extractOAuthCallback } from "./oauth-callback-router";

const callback = "video-inspiration-radar://oauth/callback?code=authorization-code&state=transaction-state";
const callbackWithIssuer = `${callback}&iss=https%3A%2F%2Faccounts.example.com`;

describe("extractOAuthCallback", () => {
  it("returns the only complete exact callback argument", () => {
    expect(extractOAuthCallback(["video-inspiration-radar.exe", callback])).toBe(callback);
  });

  it("returns Clerk's exact callback when the authorization response includes iss", () => {
    expect(extractOAuthCallback(["video-inspiration-radar.exe", callbackWithIssuer])).toBe(callbackWithIssuer);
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

  it.each([
    "video-inspiration-radar://oauth/wrong/../callback?code=c&state=s",
    "video-inspiration-radar://oauth/./callback?code=c&state=s",
    "video-inspiration-radar://oauth/callback/../callback?code=c&state=s",
    "video-inspiration-radar://oauth/%63allback?code=c&state=s",
    " video-inspiration-radar://oauth/callback?code=c&state=s",
    "video-inspiration-radar://oauth/callback?code=c&state=s ",
    "video-inspiration-radar:\n//oauth/callback?code=c&state=s",
    "video-inspiration-radar:\t//oauth/callback?code=c&state=s",
    "video-inspiration-radar://oauth/callback?code=c&&state=s",
    "video-inspiration-radar://oauth/callback?&code=c&state=s",
    "video-inspiration-radar://oauth/callback?code=c&state=s&",
    "video-inspiration-radar://oauth/callback?code=c?ignored&state=s",
    "VIDEO-INSPIRATION-RADAR://oauth/callback?code=c&state=s",
    "video-inspiration-radar://OAuth/callback?code=c&state=s",
  ])("rejects a raw argument that only canonicalizes to the callback shape: %s", (argument) => {
    expect(extractOAuthCallback([argument])).toBeNull();
  });
});
