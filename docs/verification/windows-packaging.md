# Windows packaging verification

## Offline automated verification — 2026-08-18

Accepted source commit: `3af73537560878e7de641be99dbe1da143a7e68f`.

- `npm run package:win` produced the x64 unpacked application and assisted per-user NSIS installer with the configured product name `视频灵感雷达`.
- `npm run verify-package` checked that the executable, installer, application asar, production-only main/preload/renderer entries, strict public cloud-account config, ordered database migrations, and unpacked Win x64 SQLite module are present and non-empty. An independent enumeration checked all 2,630 ASAR entries and scanned 1,859 text entries; tests, specs, fixtures, source maps, `.env`, mock paths, E2E identity, raw Clerk keys, and endpoint overrides were all zero.
- Local packaging intentionally permits an unsigned build. Setting `RADAR_RELEASE_REQUIRE_SIGNING=1` makes verification fail closed unless `CSC_LINK` is configured and both the unpacked executable and installer have a valid Authenticode signature.
- The formal release executable uses `dist/electron/main-production.js`, which imports only real platform, local-AI, and fixed cloud-account runtimes. A production smoke launched it with all mock/E2E/cloud endpoint, test identity, token-file and profile-file attack arguments/environment present; software account, Douyin, and Xiaohongshu remained logged out, the decoy directory stayed empty, no cloud token/profile file was written, and the database existed only under the explicit standard `--user-data-dir` root.
- `npm run package:test` produced a separate unpacked executable named `视频灵感雷达-E2E-ONLY.exe` under `release-e2e`. This artifact is not an installer or release candidate. Its verifier requires the explicit E2E entry and marker before the deterministic packaged workflow can run.
- The E2E-only workflow searched 24 records, rendered result cards, completed one fixture analysis, wrote and reloaded a real five-sheet `.xlsx`, inspected SQLite rows, then restarted and restored results/export history. The separate cloud-account workflow verified explicit authorization, exact callback, duplicate rejection, navigation/listener continuity, restart/offline cache, refresh, expiry, re-login, logout, signed-out restart, and bounded shutdown.
- The final serialized Vitest run passed 76 files / 947 tests. Root/cloud typechecks and both production builds passed. Source Electron E2E passed 5/5 without teardown errors.
- The exact final packaged acceptance command passed 4/4: formal negative smoke, E2E-only packaged workflow, source cloud-account lifecycle, and the same cloud-account lifecycle launched through the real E2E-only executable. The latter asserts the running EXE path and cannot silently fall back to the source Electron binary.
- The E2E-only cloud service has deterministic shutdown-race coverage: one absolute deadline bounds callback settlement and every best-effort cleanup, including rejected or never-settling removal. Callback persistence uses a temporary marker followed by a terminal-gated atomic commit, so a late callback cannot restore the account or final restart marker.
- The E2E-only output directory contained no installer.
- The assisted uninstaller script defaults to retaining local data. Its explicit delete choice targets only `$APPDATA\video-inspiration-radar`; it does not delete parent directories or external model-service storage.

These are automated package and runtime checks on the current development host. They do not constitute a clean-machine Windows 10/11 install, upgrade, uninstall, signing, SmartScreen, or live-platform acceptance matrix.

Artifact SHA-256 values from this unsigned local build:

- installer `视频灵感雷达-0.1.0-x64-setup.exe`: `1568912FC785F6467EA28AE74F20FD64A8BC4D6F1F1B990D268CF29B6CB5C892`
- formal unpacked executable `视频灵感雷达.exe`: `AF5C8C69619B09F260653F53DFF8EF8BC90E156D5E9915B185FCFA037BF449F7`
- non-release E2E-only executable `视频灵感雷达-E2E-ONLY.exe`: `55E9027610FC2712CA51280EB480BC56988AB74EEE4A1FCB35253281540E4693`

## NEEDS_USER_ENV

- [ ] Complete the real Clerk/Vercel matrix in `docs/verification/cloud-account.md`: real email login, same-instance Windows protocol callback, encrypted restart refresh, offline cache, reconnect/refresh/logout deletion, Clerk grant revocation/expiry, and Vercel sensitive-log inspection.

- [ ] On a clean Windows 10 test account, install the NSIS artifact, launch it, upgrade over the installed version, and confirm that application history remains available.
- [ ] Repeat the clean install, launch, and upgrade workflow on a clean Windows 11 test account.
- [ ] Uninstall once with `保留本地数据与模型`, reinstall, and confirm retained history. Then uninstall with `删除本地数据与模型` and confirm only the application's exact user-data directory is removed while external model storage remains intact.
- [ ] Build in the release-signing environment with the intended certificate, set `RADAR_RELEASE_REQUIRE_SIGNING=1`, run package verification, and inspect Authenticode publisher/trust and SmartScreen behavior on both target Windows versions.
- [ ] With real local-model/ASR configuration and visible Douyin/Xiaohongshu test-account login, run the release-plan limit-3 platform checks, combined search, restart, Excel export, and sanitized-log inspection.

Do not mark these checks passed from the deterministic packaged smoke, an unsigned local artifact, or fixture analysis output.
