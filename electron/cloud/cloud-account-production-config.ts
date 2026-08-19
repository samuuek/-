import { readFileSync } from "node:fs";
import path from "node:path";

import type { CloudAccountPublicConfig } from "./cloud-account-contract";
import { parseCloudAccountProductionConfig } from "./cloud-account-production-schema.cjs";

const INVALID_CONFIGURATION_MESSAGE = "Invalid cloud account production configuration";
export { parseCloudAccountProductionConfig } from "./cloud-account-production-schema.cjs";

export function loadCloudAccountProductionConfig(): CloudAccountPublicConfig {
  try {
    const rawConfig = readFileSync(path.join(__dirname, "cloud-account-production.json"), "utf8");
    return parseCloudAccountProductionConfig(JSON.parse(rawConfig) as unknown);
  } catch {
    throw new Error(INVALID_CONFIGURATION_MESSAGE);
  }
}
