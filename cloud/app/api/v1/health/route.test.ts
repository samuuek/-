import { expect, it } from "vitest";
import { GET } from "./route";

it("returns the exact public health response", async () => {
  const response = await GET();

  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/json");
  expect(await response.json()).toEqual({ status: "ok", schemaVersion: 1 });
});
