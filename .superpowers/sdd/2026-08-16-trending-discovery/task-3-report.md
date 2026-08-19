# Task 3 report: Platform-visible discovery adapters

## Outcome

Added bounded, authenticated-page trending adapters for Douyin and Xiaohongshu. Both adapters emit normalized `VideoRecord` values with a stable platform identity and connector version, use only normally visible hot/discovery cards, and share the existing browser policy and page lifecycle. No IPC or UI files changed.

## RED evidence

- Initial focused command: `npm test -- src/connectors/douyin/douyin-trending.test.ts src/connectors/xiaohongshu/xiaohongshu-trending.test.ts`.
- Expected result: both suites failed to resolve their not-yet-created production adapters.
- Selector-drift regression RED: two tests received raw platform parser errors instead of the required typed unsupported-page pause.

## GREEN implementation

- Douyin navigates only to `https://www.douyin.com/hot`; Xiaohongshu navigates only to `https://www.xiaohongshu.com/explore`.
- Both connectors use authenticated `SessionManager` contexts, `BrowserPolicy` navigation and serial delay, strict Top 5/10/20 limits, stable-key deduplication, bounded SPA hydration, bounded no-progress detection, and a hard 20-scroll cap.
- Verification and login signals pause immediately with typed `ConnectorPauseError` metadata. The visible page is retained for manual action; return, abort, ordinary completion, and failures use the shared bounded page cleanup.
- Parsed output includes platform, title, hashtags, author, publication time, visible metrics, original canonical link, platform video ID, and capture time. Missing values stay `null`; no metric is inferred.
- Parser schema drift fails closed as a typed unsupported-page pause.
- Fixture files are explicitly marked `SYNTHETIC REPRESENTATIVE FIXTURE`; they are hand-authored and sanitized, not claimed as live captures.

## Offline verification

- Focused GREEN: 2 files, 15 tests passed.
- Adjacent parser, page-state, page-lifecycle, and trending-service gate: 7 files, 152 tests passed.
- `npm run typecheck`: passed after test contexts were made structurally complete.

## NEEDS_USER_LOGIN

- Replace or supplement each synthetic representative fixture with a sanitized fixture captured from the currently authenticated normal discovery page. Remove scripts, cookies, headers, tokens, personal account identifiers, and unrelated content before committing.
- Run an authenticated `limit=3` smoke for Douyin and Xiaohongshu.
- Calibrate the current visible selectors and confirm which follower, comment, collection, and publication-time fields are actually visible on each platform. Keep unavailable fields `null`.
- Manually confirm login-expired and verification pages retain the window and pause without further automated interaction.

## Review fix round 1 — bounded, isolated discovery

- Each adapter now filters null, invalid, future, and out-of-window publication times before counting or yielding Top N. Newly traversed stale cards count as bounded traversal progress, so eligible cards beyond a stale prefix remain reachable without weakening the hard scroll cap.
- Recovery pages are isolated by `platform + owner` and matched against an expected route. Existing search callers default to `search`; trending explicitly retains, focuses, and claims only `trending` pages, then cleans them through the same bounded lifecycle.
- Shared connector dependency reads and `newPage` now have injectable absolute deadlines. Late resolves/rejects are consumed, and a page arriving after timeout or abort is closed under its own bounded cleanup deadline.
- Browser navigation applies an injectable absolute deadline to every retry attempt. Session profile launch, login-page operations, focus, and restored-session detection are bounded; late contexts are closed and per-platform queues are released.
- After navigation, safety signals retain priority, then each adapter requires its exact normal discovery route (`/hot` or `/explore`). Other official routes fail closed with a typed unsupported-page pause.

### Round 1 TDD and verification

- RED: 10 expected failures across five files proved stale Top N counting, cross-owner recovery replacement, missing absolute deadlines, and missing discovery-route allowlists.
- Additional traversal RED proved that new stale cards must reset bounded no-progress counting until an eligible card appears.
- Focused GREEN: 5 files, 82 tests passed.
- Search/trending/browser/session adjacent gate: 9 files, 261 tests passed.
- Full-suite first run: 464/465 passed; only compiled database runtime exceeded its fixed 15-second nested-build timeout during concurrent work.
- Isolated compiled database runtime rerun: 1/1 passed, nested build completed in 11.79 seconds.
- `npm run typecheck`: passed after concurrent UI edits settled.
