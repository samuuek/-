import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import { createCloudFunctionMain } from "./index.js";
import { SafeLogger } from "./src/safe-logger.js";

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

  it("contains platform-context and router failures behind a fixed public response", async () => {
    const contextFailure = createCloudFunctionMain({
      getWXContext: () => { throw new Error("identity backend failure"); },
      handle: async () => ({ ok: true })
    });
    const routerFailure = createCloudFunctionMain({
      getWXContext: () => ({ OPENID: "platform-openid" }),
      handle: async () => { throw new Error("database failure"); }
    });
    const loggerFailure = createCloudFunctionMain({
      getWXContext: () => ({ OPENID: "platform-openid" }),
      handle: async () => new SafeLogger({ async write() { throw new Error("log store failure"); } }).log({ event: "request_completed", count: 1 })
    });

    await expect(contextFailure({}, {})).resolves.toEqual({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
    await expect(routerFailure({}, {})).resolves.toEqual({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
    await expect(loggerFailure({}, {})).resolves.toEqual({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
  });

  it("builds and invokes the CommonJS root cloud-function main handler", async () => {
    const miniappRoot = resolve(__dirname, "../..");
    const artifact = resolve(miniappRoot, "cloudfunctions/api/index.js");
    execFileSync(process.execPath, [
      resolve(miniappRoot, "node_modules/esbuild/bin/esbuild"),
      "cloudfunctions/api/index.ts", "--bundle", "--platform=node", "--format=cjs", "--target=node18",
      "--outfile=cloudfunctions/api/index.js", "--external:wx-server-sdk"
    ], { cwd: miniappRoot, stdio: "pipe" });

    expect(existsSync(artifact)).toBe(true);
    runCompiledArtifact(artifact, miniappRoot);
  });

  it("has the subpackage build emit the same clean-checkout root handler artifact", async () => {
    const miniappRoot = resolve(__dirname, "../..");
    const packageRoot = resolve(miniappRoot, "cloudfunctions/api");
    const artifact = resolve(packageRoot, "index.js");
    rmSync(artifact, { force: true });
    if (process.platform === "win32") {
      execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "npm run build"], { cwd: packageRoot, stdio: "pipe" });
    } else {
      execFileSync("npm", ["run", "build"], { cwd: packageRoot, stdio: "pipe" });
    }

    expect(existsSync(artifact)).toBe(true);
    runCompiledArtifact(artifact, packageRoot);
  });
});

function runCompiledArtifact(artifact: string, cwd: string) {
  const program = [
    "const artifact = process.argv[1];",
    "const compiled = require(artifact);",
    "if (typeof compiled.main !== 'function') process.exit(1);",
    "Promise.resolve(compiled.main({ operation: 'unknown', payload: {} }, {}))",
    ".then((response) => { if (!response || response.ok !== false) process.exit(2); })",
    ".catch(() => process.exit(3));"
  ].join(" ");
  execFileSync(process.execPath, ["-e", program, artifact], { cwd, stdio: "pipe" });
}
