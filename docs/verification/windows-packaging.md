# Windows packaging verification

## Offline automated verification — 2026-08-17

- `npm run package:win` produced the x64 unpacked application and assisted per-user NSIS installer with the configured product name `视频灵感雷达`.
- `npm run verify-package` checked that the executable, installer, application asar, compiled main/preload/renderer entries, ordered database migrations, and unpacked Win x64 SQLite module are present and non-empty. It also confirmed that application test artifacts are excluded.
- Local packaging intentionally permits an unsigned build. Setting `RADAR_RELEASE_REQUIRE_SIGNING=1` makes verification fail closed unless `CSC_LINK` is configured and both the unpacked executable and installer have a valid Authenticode signature.
- `npm run test:packaged` launched the real unpacked executable with the three-part packaged-test guard and Playwright-isolated user data. The deterministic workflow searched 24 records, rendered result cards, completed one fixture analysis, wrote a real `.xlsx` workbook, reloaded its five worksheets with ExcelJS, and inspected persisted search/analysis/export rows in SQLite.
- The smoke test then closed and relaunched the same packaged executable against the same isolated directory, restoring result cards and the export-history entry. Normal packaged launches cannot enable fixture connectors with `--mock-connectors` alone.
- The final serialized Vitest run passed 57 files / 677 tests. TypeScript typecheck, the production build, and compiled application/database/local-ASR runtime verification (3 files / 9 tests) passed.
- The source Electron acceptance suite passed 4/4 workflows, and the packaged executable smoke passed 1/1 workflow.
- The assisted uninstaller script defaults to retaining local data. Its explicit delete choice targets only `$APPDATA\video-inspiration-radar`; it does not delete parent directories or external model-service storage.

These are automated package and runtime checks on the current development host. They do not constitute a clean-machine Windows 10/11 install, upgrade, uninstall, signing, SmartScreen, or live-platform acceptance matrix.

## NEEDS_USER_ENV

- [ ] On a clean Windows 10 test account, install the NSIS artifact, launch it, upgrade over the installed version, and confirm that application history remains available.
- [ ] Repeat the clean install, launch, and upgrade workflow on a clean Windows 11 test account.
- [ ] Uninstall once with `保留本地数据与模型`, reinstall, and confirm retained history. Then uninstall with `删除本地数据与模型` and confirm only the application's exact user-data directory is removed while external model storage remains intact.
- [ ] Build in the release-signing environment with the intended certificate, set `RADAR_RELEASE_REQUIRE_SIGNING=1`, run package verification, and inspect Authenticode publisher/trust and SmartScreen behavior on both target Windows versions.
- [ ] With real local-model/ASR configuration and visible Douyin/Xiaohongshu test-account login, run the release-plan limit-3 platform checks, combined search, restart, Excel export, and sanitized-log inspection.

Do not mark these checks passed from the deterministic packaged smoke, an unsigned local artifact, or fixture analysis output.
