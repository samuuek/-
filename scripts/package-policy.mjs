const DEVELOPMENT_ARTIFACT = /(?:^|\/)(?:e2e|test-results|tests?|specs?|fixtures?|__tests__)(?:\/|$)|\.(?:test|spec)\.[^/]+$|\.map$|(?:^|\/)[^/]*mock[^/]*(?:\/|$)/i;
const TEST_RUNTIME_MARKER = /--mock-connectors|RADAR_PACKAGED_E2E|MockConnector/;

export function assertReleasePackagePolicy(entries, readText) {
  for (const rawEntry of entries) {
    const entry = rawEntry.replaceAll("\\", "/");
    if (DEVELOPMENT_ARTIFACT.test(entry)) {
      throw new Error(`Release package contains development artifact: ${entry}`);
    }
    if (entry.startsWith("/dist/") && /\.(?:js|cjs|mjs)$/.test(entry)) {
      const text = readText(entry);
      if (TEST_RUNTIME_MARKER.test(text)) {
        throw new Error(`Release package contains test runtime marker: ${entry}`);
      }
    }
  }
}
