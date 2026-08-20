import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), "utf8");

describe("Windows packaging configuration", () => {
  it("builds an x64 signed-ready per-user NSIS installer and unpacked application", () => {
    const configuration = read("electron-builder.yml");
    const packageJson = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

    expect(configuration).toMatch(/^appId:\s*com\.video-inspiration\.radar/m);
    expect(configuration).toMatch(/^productName:\s*视频灵感雷达/m);
    expect(configuration).toMatch(/target:\s*nsis[\s\S]*arch:[\s\S]*-\s*x64/);
    expect(configuration).toMatch(/oneClick:\s*false/);
    expect(configuration).toMatch(/perMachine:\s*false/);
    expect(configuration).toMatch(/allowElevation:\s*false/);
    expect(configuration).toMatch(/include:\s*build\/installer\.nsh/);
    expect(configuration).toMatch(/forceCodeSigning:\s*false/);
    expect(configuration).toMatch(/^npmRebuild:\s*false/m);
    expect(configuration).toMatch(/^electronDist:\s*node_modules\/electron\/dist/m);
    expect(configuration).toContain('- "!dist/e2e/**/*"');
    expect(configuration).toMatch(/extraMetadata:[\s\S]*main:\s*dist\/electron\/main-production-bootstrap\.js/);
    for (const excluded of ["*.test.js", "*.spec.js", "fixtures", "*.map", "mock-"]) {
      expect(configuration, `release config must exclude ${excluded}`).toContain(excluded);
    }
    const verifier = read("scripts", "verify-package.mjs");
    expect(verifier).toContain('"prebuilds", "win32-x64.node"');
    for (const migration of [
      "001-initial.sql",
      "002-result-snapshots-and-outcomes.sql",
      "003-search-job-recovery.sql",
      "004-trending-discovery-snapshots.sql",
      "005-trending-snapshot-format.sql",
      "006-video-analyses.sql",
    ]) expect(verifier).toContain(migration);
    expect(packageJson.scripts["package:win"]).toContain("electron-builder --win nsis --x64");
    expect(packageJson.scripts["test:packaged"]).toContain("e2e/packaged-app.spec.ts");
    expect(packageJson.scripts["verify-package"]).toBe("node scripts/verify-package.mjs");
    expect(packageJson.scripts["package:test"]).toContain("electron-builder.e2e.yml");
    expect(packageJson.scripts.dev).toContain("npm run build:test");
    expect(packageJson.scripts["test:e2e"]).toContain("npm run build:test");
  });

  it("uses a production-only entry that has no fixture runtime imports or switches", () => {
    const productionMain = read("electron", "main-production.ts");
    expect(productionMain).not.toMatch(/mock|fixture|RADAR_E2E|--packaged-e2e|--mock-connectors/i);
    expect(productionMain).toContain("new DouyinConnector");
    expect(productionMain).toContain("new XiaohongshuConnector");
    expect(productionMain).toContain('getSwitchValue("user-data-dir")');
    expect(productionMain.indexOf("mkdirSync(applicationUserDataDirectory")).toBeGreaterThan(-1);
    expect(productionMain.indexOf("mkdirSync(applicationUserDataDirectory")).toBeLessThan(
      productionMain.indexOf("openDatabase("),
    );
  });

  it("offers a safe uninstall choice that can delete only the explicit application userData", () => {
    const installer = read("build", "installer.nsh");
    const main = read("electron", "main.ts");

    expect(installer).toContain("保留本地数据与模型");
    expect(installer).toContain("删除本地数据与模型");
    expect(installer).toContain('RMDir /r "$APPDATA\\video-inspiration-radar"');
    expect(installer).not.toMatch(/RMDir\s+\/r\s+"(?:\$APPDATA|\$LOCALAPPDATA|\$PROFILE)"/i);
    expect(installer).not.toMatch(/\.ollama|Programs\\|\$HOME|\$PROFILE/i);
    expect(installer).toContain('StrCpy $isForceCurrentInstall "1"');
    expect(installer).not.toContain("MUI_HEADER_TEXT");
    expect(installer).toMatch(/!ifdef BUILD_UNINSTALLER[\s\S]*Function un\.RadarDataChoiceCreate[\s\S]*!endif/);
    expect(main).toContain('path.join(app.getPath("appData"), "video-inspiration-radar")');
  });

  it("keeps local signing optional but can fail closed in release CI", () => {
    const verifier = read("scripts", "verify-package.mjs");
    expect(verifier).toContain("RADAR_RELEASE_REQUIRE_SIGNING");
    expect(verifier).toContain("CSC_LINK");
    expect(verifier).not.toMatch(/console\.log\([^)]*(?:CSC_LINK|CSC_KEY_PASSWORD)/);
  });

  it("makes the verifier reject compiled tests, fixtures, source maps, and mock markers", () => {
    const verifier = read("scripts", "verify-package.mjs");
    expect(verifier).toContain("assertReleasePackagePolicy");
    const policy = read("scripts", "package-policy.mjs");
    expect(policy).toMatch(/\.test|\.spec|fixtures|\.map/);
    expect(policy).toMatch(/mock-connectors|RADAR_PACKAGED_E2E|MockConnector/);
  });
});
