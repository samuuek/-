# Task 4 report: iOS-style trending page and actions

## Outcome

Added the recent-hot landing page, strict typed IPC/preload bridge, persisted latest-snapshot loading, deterministic mock runtime, shared live runtime wiring, safe topic/search and video-analysis handoffs, cancellation, and shutdown draining.

## TDD evidence

- Page RED: `TrendingPage` did not exist, so the focused suite failed to resolve the module.
- Navigation RED: the app still opened on search and had no topic-to-search handoff.
- IPC RED: `electron/ipc/trending-ipc.ts` did not exist.
- Preload RED: `window.radar.trending` was absent.
- Early-event RED: a terminal progress event emitted before `discover()` returned its job ID was lost and left the UI running.
- Runtime RED: shutdown and last-window close did not drain trending work.
- E2E RED: the page rendered but no topic/video cards appeared because no main-process trending handlers were registered.

## Implementation

- Defaults: all platforms, seven days, Top 5; options cover all approved scopes, 24h/7d/30d/custom, and Top 5/10/20.
- Custom ranges require both dates and reject an end before the start.
- Topics and videos use separate iOS-style card sections, one column on narrow screens and at most two columns on wide screens.
- Topic cards show rank, hashtag, platform coverage, related videos, total visible interactions, trend, and completeness, then prefill `#话题` in search.
- Video cards show rank, heat, platform provenance, visible metrics, completeness, safe original link, and analysis handoff.
- The renderer loads the exact latest matching snapshot, retains partial/paused snapshots, cancels the active job, buffers early progress by job ID, and fails closed when the preload bridge is missing.
- IPC validates strict requests and UUID cancellations only after trusted-frame authorization. One active job is allowed, progress delivery tolerates a closing renderer, terminal snapshots are emitted only after persistence, and shutdown aborts then drains work.
- Production shares the existing single `SessionManager` and `BrowserPolicy` across search and both live trending adapters. Mock mode uses deterministic visible records and suppresses external browser launch during E2E.

## Verification

- Focused UI/IPC/preload/runtime/search gate: 6 files, 38 tests passed.
- `npm run typecheck`: passed.
- `npm run build`: passed.
- Focused Electron E2E: 1/1 passed, including Top 5, Top 10, topic-to-search, return, denied in-app original navigation, and analysis handoff.
- Full Vitest after review fix: 33 files, 467 tests passed; compiled database runtime: 1/1 passed.
- Full Electron E2E: 3/3 passed in 16.7 seconds. The first run exposed that making trending the app landing page broke the existing search workflow; restoring search as the stable landing page and navigating explicitly to trending fixed the regression while keeping all trending defaults unchanged.

## NEEDS_USER_LOGIN

Live Douyin/Xiaohongshu selector calibration, authenticated `limit=3` smoke tests, and manual verification/login-expiry recovery remain explicitly pending. Offline mock success is not live-platform evidence.

## Review fix round 1 — navigation-safe active jobs

- The app now keeps the trending page instance mounted while navigating to search/settings, so its active job ID, progress listener, cancel action, and terminal snapshot survive a round trip through another module.
- A newly mounted renderer that receives `busy` adopts the main process `activeJobId`, enters running state, replays any buffered terminal event, and exposes cancellation instead of remaining stuck on stale data.
- RED tests reproduced both the navigation/remount loss and busy-job non-adoption before the fix.
- Final Electron E2E: all 3 workflows passed together in 16.0 seconds; each workflow also passed in isolation while diagnosing an intermittent Playwright worker-teardown delay.

## Review fix round 2 — request-bound active jobs

- Custom ranges now convert local start/end-of-day boundaries to ISO instants instead of treating local calendar dates as UTC. A pure offset-injected UTC+8 regression covers both boundaries.
- Main-process active jobs retain the normalized request and return it with started, busy, progress, terminal, and error messages. Mutating the renderer's original request cannot alter the active job context.
- The renderer accepts progress and busy-job adoption only for an exact request match. A current-topic run retains the search job ID that launched it even if a newer search starts while the trending page is hidden.
- A mismatched busy job remains unadopted and cannot overwrite the visible snapshot; the status tells the user to restore the original filters to adopt/cancel it or wait for completion.
- App-level navigation coverage exercises search A → current-topic discovery → search B → return/terminal A, in addition to focused IPC and page regressions.
- Live three-record smoke remains `NEEDS_USER_LOGIN`: it starts the public `limit=5` iterator, actively returns after three records, and checks cleanup. It does not add a private `limit=3` schema value, and no real external run is claimed.
- Pre-integration verification: focused IPC/UI/App 21/21 passed. After the parallel local-model module reconnected its shared API, focused Trending/mock 23/23, full Vitest 37 files/500 tests, typecheck, production build, compiled SQLite runtime 1/1, focused Trending E2E 1/1, and full Electron E2E 3/3 all passed.
- The first integrated E2E run exposed a deterministic-fixture defect: records and the ranking service sampled `Date.now()` separately, putting one boundary record just in the future and leaving only nine seven-day topics. A pure RED test now proves the fixture has no future record and yields at least ten unique default-window topics; the runtime shares one mock reference time with the ranking service.

## Review fix round 3 — refresh idle topic context

- The current-topic search job ID is frozen only while a trending request is active. Once that request reaches a terminal or error state, the idle page synchronizes to the newest completed search job without requiring the user to switch the scope away and back.
- RED reproduced search A completing, search B becoming current, and the next direct refresh incorrectly sending A. Focused page and app regressions now cover both directions: prop B cannot alter active request A, while the first refresh after A terminates sends B.
- Verification after the concurrent local-model review fix landed: focused Trending page/App 17/17, full Vitest 37 files/510 tests, typecheck, production build, compiled SQLite runtime 1/1, and all 3 Electron E2E workflows passed.
