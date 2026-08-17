import path from "node:path";

interface RuntimeModeInput { isPackaged: boolean; args: readonly string[]; e2eDataDirectory?: string }

export function shouldUseDeterministicMockRuntime(input: RuntimeModeInput): boolean {
  if (typeof input.e2eDataDirectory !== "string" || !path.isAbsolute(input.e2eDataDirectory)) return false;
  const e2eRoot = path.resolve(process.cwd(), "test-results");
  const candidate = path.resolve(input.e2eDataDirectory);
  const relative = path.relative(e2eRoot, candidate);
  const isolated = relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative) && /^(?:[a-z0-9-]+-)?user-data$/i.test(path.basename(candidate));
  return !input.isPackaged
    && input.args.includes("--mock-connectors")
    && isolated;
}
