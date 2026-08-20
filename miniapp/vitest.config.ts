import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["shared/**/*.test.ts", "cloudfunctions/**/*.test.ts", "miniprogram/**/*.test.ts"]
  }
});
