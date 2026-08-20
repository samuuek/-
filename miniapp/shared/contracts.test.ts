import { describe, expect, it } from "vitest";

import { parseCloudRequest } from "./contracts.js";

describe("parseCloudRequest", () => {
  it("rejects unknown top-level fields", () => {
    expect(() =>
      parseCloudRequest({
        operation: "search/videos",
        payload: { keyword: "穿搭", page: 1 },
        extra: true
      })
    ).toThrow();
  });

  it("rejects blank search keywords", () => {
    expect(() =>
      parseCloudRequest({
        operation: "search/videos",
        payload: { keyword: "", page: 1 }
      })
    ).toThrow();
  });

  it("accepts favorites list pagination requests", () => {
    expect(
      parseCloudRequest({
        operation: "favorites/list",
        payload: { page: 1 }
      })
    ).toEqual({
      operation: "favorites/list",
      payload: { page: 1 }
    });
  });
});
