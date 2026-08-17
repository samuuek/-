# Trending discovery verification

## Offline status

- Deterministic ranking, snapshot persistence, orchestration, and both visible-page discovery adapters have automated offline coverage.
- Platform adapter fixtures are synthetic representative sanitized HTML. They are intentionally labelled synthetic and are not evidence of a live platform capture.
- The renderer/IPC workflow has automated coverage for default all-platform/7-day/Top-5 loading, Top 10 refresh, custom-date validation, separate topic/video cards, topic-to-search prefill, safe original links, video-analysis handoff, cancellation, partial snapshots, latest-snapshot restore, strict trusted IPC, missing-bridge failure, and early terminal progress.
- Production runtime wiring shares one session manager and browser policy across search and live trending adapters. Deterministic mock mode covers the complete Electron workflow without network access or launching an external browser.
- Full offline gate: 33 Vitest files / 467 tests, typecheck, production build, compiled SQLite runtime 1/1, and all 3 Electron E2E workflows passed together. Existing search remains the landing page; “热门发现” opens the new module with all/7-day/Top-5 defaults.
- Active-job navigation regression coverage confirms that leaving and returning to the module preserves cancellation and applies the eventual terminal snapshot; a fresh renderer can also adopt a `busy.activeJobId`.

## NEEDS_USER_LOGIN

- [ ] Capture sanitized authenticated Douyin visible hot-page fixture and calibrate selectors.
- [ ] Capture sanitized authenticated Xiaohongshu visible discovery-page fixture and calibrate selectors.
- [ ] Run Douyin authenticated `limit=3` smoke and record visible metric availability.
- [ ] Run Xiaohongshu authenticated `limit=3` smoke and record visible metric availability.
- [ ] Confirm verification and login-expired pauses retain the visible page for manual action without further automation.

Do not mark these checks passed from synthetic fixtures or offline mocks.
