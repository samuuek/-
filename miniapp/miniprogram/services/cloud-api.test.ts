import { describe, expect, it } from "vitest";

import type { CloudRequest } from "../../shared/contracts.js";
import type { AccountStatus } from "../../shared/domain.js";

import { callCloud } from "./cloud-api.js";

type CallFunctionResult = { result: unknown };

function createCloudAdapter(implementation: (options: { name: "api"; data: CloudRequest }) => Promise<CallFunctionResult>) {
  return {
    callFunction: implementation
  };
}

describe("callCloud", () => {
  it("maps cloud rejections to the safe unavailable client code", async () => {
    const api = createCloudAdapter(async () => {
      throw new Error("OPENID leaked in transport failure");
    });

    await expect(
      callCloud(api, {
        operation: "account/status",
        payload: {}
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("rejects malformed strict responses instead of trusting the generic return type", async () => {
    const api = createCloudAdapter(async () => ({
      result: {
        ok: true,
        operation: "account/status",
        data: {
          authenticated: true,
          allowed: false,
          requestState: "pending",
          requestCode: "REQ-1234",
          dataMode: "fixture"
        },
        leaked: "extra-field"
      }
    }));

    await expect(
      callCloud<AccountStatus>(api, {
        operation: "account/status",
        payload: {}
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("maps cloud error payloads to safe client errors without exposing the cloud message", async () => {
    const api = createCloudAdapter(async () => ({
      result: {
        ok: false,
        error: {
          code: "ACCESS_DENIED",
          message: "stack=openId-123"
        }
      }
    }));

    const error = await callCloud<AccountStatus>(api, {
      operation: "account/status",
      payload: {}
    }).catch((value: unknown) => value);

    expect(error).toMatchObject({ code: "ACCESS_DENIED" });
    expect(String(error)).not.toContain("openId-123");
  });

  it("returns parsed account status data for a valid strict response", async () => {
    const status: AccountStatus = {
      authenticated: true,
      allowed: false,
      requestState: "pending",
      requestCode: "REQ-1234",
      dataMode: "fixture"
    };

    const api = createCloudAdapter(async () => ({
      result: {
        ok: true,
        operation: "account/status",
        data: status
      }
    }));

    await expect(
      callCloud<AccountStatus>(api, {
        operation: "account/status",
        payload: {}
      })
    ).resolves.toEqual(status);
  });

  it("rejects a structurally valid response for the wrong operation", async () => {
    const api = createCloudAdapter(async () => ({
      result: {
        ok: true,
        operation: "favorites/list",
        data: { items: [], page: 1, hasMore: false }
      }
    }));

    await expect(
      callCloud<AccountStatus>(api, {
        operation: "account/status",
        payload: {}
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });
});
