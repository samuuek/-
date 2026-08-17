# Trending discovery verification

## Offline status

- Deterministic ranking, snapshot persistence, orchestration, and both visible-page discovery adapters have automated offline coverage.
- Platform adapter fixtures are synthetic representative sanitized HTML. They are intentionally labelled synthetic and are not evidence of a live platform capture.
- The renderer/IPC workflow has automated coverage for default all-platform/7-day/Top-5 loading, Top 10 refresh, custom-date validation, separate topic/video cards, topic-to-search prefill, safe original links, video-analysis handoff, cancellation, partial snapshots, latest-snapshot restore, strict trusted IPC, missing-bridge failure, and early terminal progress.
- Production runtime wiring shares one session manager and browser policy across search and live trending adapters. Deterministic mock mode covers the complete Electron workflow without network access or launching an external browser.
- Full offline gate after integration: 37 Vitest files / 500 tests, typecheck, production build, compiled SQLite runtime 1/1, and all 3 Electron E2E workflows passed together. Existing search remains the landing page; “热门发现” opens the new module with all/7-day/Top-5 defaults.
- Active-job navigation regression coverage confirms that leaving and returning to the module preserves cancellation and applies the eventual terminal snapshot. Active jobs carry their normalized request through start, busy, and progress events; the renderer adopts a busy job only when every filter, including the frozen current-topic search job ID, matches.
- Custom dates are converted from the user's local calendar-day boundaries (local 00:00:00.000 through 23:59:59.999) to ISO instants; the non-UTC regression uses an injected UTC+8 offset.
- Mock records and the mock ranking service share one reference time. The seven-day fixture deterministically contains eight dated topic records plus two shared topics, so Top 10 does not depend on millisecond timing at the future/window boundary.

## NEEDS_USER_LOGIN

- [ ] Capture sanitized authenticated Douyin visible hot-page fixture and calibrate selectors.
- [ ] Capture sanitized authenticated Xiaohongshu visible discovery-page fixture and calibrate selectors.
- [ ] Run Douyin authenticated three-record smoke and record visible metric availability. Keep the public request at `limit=5`, then have the smoke consumer actively call `iterator.return()` immediately after the third yielded record and verify page/session cleanup.
- [ ] Run Xiaohongshu authenticated three-record smoke and record visible metric availability. Keep the public request at `limit=5`, then have the smoke consumer actively call `iterator.return()` immediately after the third yielded record and verify page/session cleanup.
- [ ] Confirm verification and login-expired pauses retain the visible page for manual action without further automation.

Do not mark these checks passed from synthetic fixtures or offline mocks.
The public limit schema remains exactly 5/10/20; the three-record live smoke is consumer-side early termination, not a hidden `limit=3` request. No real external-platform run has been verified yet.
