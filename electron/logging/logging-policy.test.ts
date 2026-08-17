import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function productionTypeScriptFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root)) {
    const target = path.join(root, entry);
    if (statSync(target).isDirectory()) files.push(...productionTypeScriptFiles(target));
    else if (/\.(?:ts|tsx)$/.test(entry) && !/\.test\.(?:ts|tsx)$/.test(entry)) files.push(target);
  }
  return files;
}

describe("production logging policy", () => {
  it("has no direct console output in electron, connectors, or services", () => {
    const roots = ["electron", path.join("src", "connectors"), path.join("src", "services")];
    const violations = roots.flatMap(productionTypeScriptFiles).filter((file) =>
      /\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(readFileSync(file, "utf8")),
    );
    expect(violations).toEqual([]);
  });

  it("wires the redacting application logger into every production component that emits logs", () => {
    const main = readFileSync(path.join("electron", "main.ts"), "utf8");
    expect(main).toContain('import { applicationLogger } from "./logging/redacting-logger"');
    expect(main).toMatch(/new ModelRuntime\([\s\S]*?logger:\s*applicationLogger/);
    expect(main).toMatch(/createLocalAsrRuntime\([\s\S]*?logger:\s*applicationLogger/);
  });
});
