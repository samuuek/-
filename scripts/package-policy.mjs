import productionConfigSchema from "../electron/cloud/cloud-account-production-schema.cjs";

const { parseCloudAccountProductionConfig } = productionConfigSchema;

const DEVELOPMENT_ARTIFACT = /(?:^|\/)(?:e2e|test-results|tests?|specs?|fixtures?|__tests__)(?:\/|$)|\.(?:test|spec)\.[^/]+$|\.map$|(?:^|\/)\.env(?:\.[^/]+)?$|(?:^|\/)[^/]*mock[^/]*(?:\/|$)/i;
const TEST_RUNTIME_MARKER = /--mock-connectors|RADAR_PACKAGED_E2E|MockConnector|mock-cloud-account-service|user_e2e/;
const CLOUD_ENDPOINT_OVERRIDE = /--cloud-account(?:-[a-z0-9-]+)?|CLOUD_ACCOUNT_(?:API|ISSUER|AUTHORIZATION|TOKEN|CLIENT|ENDPOINT)[A-Z0-9_]*|CLERK_API_URL/i;
const CLERK_SECRET_VALUE = /(?:CLERK_SECRET_KEY|CLERK_OAUTH_APPLICATION_ID)["']?\s*(?:=|:)\s*["']?[^\s"',;}]+/i;
const RAW_CLERK_SECRET_OR_TEST_KEY = /\b(?:sk_(?:test|live)|pk_test)_[A-Za-z0-9_-]+\b/i;
const TEXT_ENTRY = /\.(?:js|cjs|mjs|json|html|css|txt|ya?ml|env)$/i;
const PRODUCTION_CONFIG_ENTRY = "/dist/electron/cloud/cloud-account-production.json";

export function assertReleasePackagePolicy(entries, readText) {
  let hasProductionConfig = false;
  for (const rawEntry of entries) {
    const entry = rawEntry.replaceAll("\\", "/");
    if (entry === PRODUCTION_CONFIG_ENTRY) {
      hasProductionConfig = true;
      try {
        parseCloudAccountProductionConfig(JSON.parse(readText(entry)));
      } catch {
        throw new Error("Cloud account production config is invalid");
      }
    }
    if (DEVELOPMENT_ARTIFACT.test(entry)) {
      throw new Error(`Release package contains development artifact: ${entry}`);
    }
    if (TEXT_ENTRY.test(entry)) {
      const text = readText(entry);
      if (TEST_RUNTIME_MARKER.test(text)) {
        throw new Error(`Release package contains test runtime marker: ${entry}`);
      }
      if (CLOUD_ENDPOINT_OVERRIDE.test(text)) {
        throw new Error(`Release package contains cloud endpoint override: ${entry}`);
      }
      if (CLERK_SECRET_VALUE.test(text)) {
        throw new Error(`Release package contains Clerk server secret configuration: ${entry}`);
      }
      if (RAW_CLERK_SECRET_OR_TEST_KEY.test(text)) {
        throw new Error(`Release package contains raw Clerk secret or test key: ${entry}`);
      }
    }
  }
  if (!hasProductionConfig) {
    throw new Error("Cloud account production config is missing from release package");
  }
}
