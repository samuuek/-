# Windows packaging verification

## Offline automated verification — 2026-08-18

- `npm run package:win` produced the x64 unpacked application and assisted per-user NSIS installer with the configured product name `视频灵感雷达`.
- `npm run verify-package` checked that the executable, installer, application asar, production-only main/preload/renderer entries, ordered database migrations, and unpacked Win x64 SQLite module are present and non-empty. It enumerated all 2,617 asar entries and rejected tests, specs, fixtures, source maps, mock/mocking path segments, and test-runtime markers, including dependency content. An independent enumeration found zero forbidden entries after excluding Scheduler's `unstable_mock` modules and dependency Markdown such as Playwright's `request-mocking.md` from the formal build.
- Local packaging intentionally permits an unsigned build. Setting `RADAR_RELEASE_REQUIRE_SIGNING=1` makes verification fail closed unless `CSC_LINK` is configured and both the unpacked executable and installer have a valid Authenticode signature.
- The formal release executable uses `dist/electron/main-production.js`, which imports only real platform and local-AI runtimes. A production smoke launched it with the former mock arguments and environment present; it remained in the real logged-out state, ignored the decoy data directory, and created only its isolated standard `--user-data-dir` database.
- `npm run package:test` produced a separate unpacked executable named `视频灵感雷达-E2E-ONLY.exe` under `release-e2e`. This artifact is not an installer or release candidate. Its verifier requires the explicit E2E entry and marker before the deterministic packaged workflow can run.
- The E2E-only workflow searched 24 records, rendered result cards, completed one fixture analysis, wrote a real `.xlsx` workbook, reloaded its five worksheets with ExcelJS, inspected persisted search/analysis/export rows in SQLite, then restarted the same E2E-only executable and restored result cards and export history.
- The final serialized Vitest run passed 58 files / 694 tests. TypeScript typecheck and the production build passed.
- The formal release executable smoke passed 1/1 workflow, and the E2E-only packaged workflow passed 1/1 workflow.
- This verification reran the formal release and E2E-only packaged workflows independently; both passed cleanly. The E2E-only output directory contained no installer.
- The assisted uninstaller script defaults to retaining local data. Its explicit delete choice targets only `$APPDATA\video-inspiration-radar`; it does not delete parent directories or external model-service storage.

These are automated package and runtime checks on the current development host. They do not constitute a clean-machine Windows 10/11 install, upgrade, uninstall, signing, SmartScreen, or live-platform acceptance matrix.

Artifact SHA-256 values from this unsigned local build:

- installer `视频灵感雷达-0.1.0-x64-setup.exe`: `7E9B4BD097C8189EBCC65DFFE23A046F25DA54BB67BFAC86D732DC6DC3A4ABDF`
- formal unpacked executable `视频灵感雷达.exe`: `8A50F5C7C76BDD882F2F39338C0A51CAB66C46518668AB68BE6773381846C03F`
- non-release test executable `视频灵感雷达-E2E-ONLY.exe`: `5B94CDAFE7B204D10F22C9EE8AE47FA292C15D07CE6F93CF9647E572ECCE682A`

## NEEDS_USER_ENV

- [ ] On a clean Windows 10 test account, install the NSIS artifact, launch it, upgrade over the installed version, and confirm that application history remains available.
- [ ] Repeat the clean install, launch, and upgrade workflow on a clean Windows 11 test account.
- [ ] Uninstall once with `保留本地数据与模型`, reinstall, and confirm retained history. Then uninstall with `删除本地数据与模型` and confirm only the application's exact user-data directory is removed while external model storage remains intact.
- [ ] Build in the release-signing environment with the intended certificate, set `RADAR_RELEASE_REQUIRE_SIGNING=1`, run package verification, and inspect Authenticode publisher/trust and SmartScreen behavior on both target Windows versions.
- [ ] With real local-model/ASR configuration and visible Douyin/Xiaohongshu test-account login, run the release-plan limit-3 platform checks, combined search, restart, Excel export, and sanitized-log inspection.

Do not mark these checks passed from the deterministic packaged smoke, an unsigned local artifact, or fixture analysis output.
