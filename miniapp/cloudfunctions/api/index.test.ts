import { describe, expect, it } from "vitest";

import { createCloudFunctionMain } from "./index.js";

describe("cloud function entry", () => {
  it("obtains the transient caller identity from the platform context and delegates the event", async () => {
    const seen: unknown[] = [];
    const main = createCloudFunctionMain({
      getWXContext: () => ({ OPENID: "platform-openid" }),
      handle: async (event, openId) => {
        seen.push(event, openId);
        return { ok: false, error: { code: "ACCESS_DENIED" } };
      }
    });

    await expect(main({ operation: "unknown", payload: {} }, {})).resolves.toEqual({
      ok: false,
      error: { code: "ACCESS_DENIED" }
    });
    expect(seen).toEqual([{ operation: "unknown", payload: {} }, "platform-openid"]);
  });

  it("fails closed when the platform context has no caller identity", async () => {
    const main = createCloudFunctionMain({
      getWXContext: () => ({}),
      handle: async () => ({ ok: true })
    });

    await expect(main({ operation: "account/status", payload: {} }, {})).resolves.toEqual({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" }
    });
  });
});
