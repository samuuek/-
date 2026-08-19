# Platform Connectors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace mock data with user-initiated, low-frequency searches against authenticated Douyin and Xiaohongshu web sessions while preserving manual verification and safe failure behavior.

**Architecture:** Each platform connector owns a persistent Chromium profile, login detection, search navigation, and public-page extraction behind the shared `PlatformConnector` interface. A shared browser policy enforces serial access, random delay, caps, cancellation, and immediate pause on verification or unsupported page structure.

**Tech Stack:** Electron, Playwright, TypeScript, Vitest, local encrypted session storage

## Global Constraints

- Never store passwords or SMS codes.
- Do not bypass CAPTCHA, risk controls, login, rate limits, paywalls, geographic restrictions, or platform access controls.
- Search is user initiated and serial, with a default maximum of 50 results per platform.
- A verification page pauses the task and requires the user to complete it manually.
- Only read data visible to the authenticated user in the normal webpage.
- Platform failures must not break history, AI, export, or the other platform.
- Selectors and platform-specific parsing stay inside their connector package.

---

## File Structure

- `electron/browser/session-manager.ts`: persistent per-platform Chromium contexts and login windows.
- `electron/browser/browser-policy.ts`: delay, cap, abort, and verification rules.
- `electron/security/credential-store.ts`: Windows-protected storage for session metadata only.
- `src/connectors/douyin/douyin-connector.ts`: Douyin login and search adapter.
- `src/connectors/douyin/douyin-parser.ts`: Douyin DOM-to-domain parsing.
- `src/connectors/xiaohongshu/xiaohongshu-connector.ts`: Xiaohongshu login and search adapter.
- `src/connectors/xiaohongshu/xiaohongshu-parser.ts`: Xiaohongshu DOM-to-domain parsing.
- `src/connectors/shared/page-state.ts`: login, verification, empty, and unsupported-page detection.
- `electron/ipc/account-ipc.ts`: login, logout, and account-status IPC.
- `src/features/settings/PlatformAccounts.tsx`: account controls and manual verification state.

### Task 1: Persistent platform sessions and account status

**Files:**
- Create: `electron/browser/session-manager.ts`
- Create: `electron/security/credential-store.ts`
- Create: `electron/ipc/account-ipc.ts`
- Modify: `electron/preload.ts`
- Create: `src/features/settings/PlatformAccounts.tsx`
- Test: `electron/browser/session-manager.test.ts`
- Test: `src/features/settings/PlatformAccounts.test.tsx`

**Interfaces:**
- Consumes: `Platform`.
- Produces: `SessionManager.openLogin(platform)`, `.getStatus(platform)`, `.getContext(platform)`, `.clearSession(platform)`, and `AccountStatus = "logged-out" | "authenticated" | "expired" | "verification-required"`.

- [ ] **Step 1: Write failing session-isolation tests**

Test that Douyin and Xiaohongshu resolve to different persistent profile directories, clearing one never clears the other, and `credential-store` rejects values containing `password`, `smsCode`, or raw cookie strings.

- [ ] **Step 2: Run the session tests and verify failure**

Run: `npm test -- electron/browser/session-manager.test.ts`

Expected: FAIL because session management does not exist.

- [ ] **Step 3: Implement isolated login windows**

Use one persistent Playwright context per platform under `app.getPath("userData")/sessions/<platform>`. Login must occur in a visible window. Store only platform, profile directory, status, and last verification time through Windows-protected storage; the Chromium profile owns its cookies.

- [ ] **Step 4: Add account UI tests and implementation**

The settings page must display each platform independently with `扫码登录`, `重新登录`, and `退出登录`. A logged-in platform becomes available in the search platform selector; logged-out platforms remain visible but disabled.

- [ ] **Step 5: Verify and commit**

Run: `npm test -- electron/browser/session-manager.test.ts src/features/settings/PlatformAccounts.test.tsx && npm run typecheck`

```powershell
git add electron/browser electron/security electron/ipc electron/preload.ts src/features/settings
git commit -m "feat: add isolated platform login sessions"
```

### Task 2: Shared browser safety policy

**Files:**
- Create: `electron/browser/browser-policy.ts`
- Create: `src/connectors/shared/page-state.ts`
- Test: `electron/browser/browser-policy.test.ts`
- Test: `src/connectors/shared/page-state.test.ts`

**Interfaces:**
- Consumes: `AbortSignal`, platform page title, URL, and visible text.
- Produces: `BrowserPolicy.waitBeforeNext(signal)`, `.assertWithinLimit(scanned, limit)`, and `detectPageState(input): "content" | "logged-out" | "verification" | "empty" | "unsupported"`.

- [ ] **Step 1: Write failing policy tests**

Use fake timers to verify each inter-page wait is between 1,800 and 3,500 milliseconds, abort ends the wait immediately, limits cannot exceed the request value, and text containing `请完成验证` or `安全验证` returns `verification`.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- electron/browser/browser-policy.test.ts src/connectors/shared/page-state.test.ts`

Expected: FAIL because the policy modules do not exist.

- [ ] **Step 3: Implement policy and typed stop reasons**

Define `ConnectorPauseError` with reasons `login-expired`, `verification-required`, and `unsupported-page`. Do not add retry logic for verification. Network navigation may retry three times with exponential delays of 2, 4, and 8 seconds.

- [ ] **Step 4: Run tests and commit**

Run: `npm test -- electron/browser/browser-policy.test.ts src/connectors/shared/page-state.test.ts`

```powershell
git add electron/browser/browser-policy.ts src/connectors/shared
git commit -m "feat: enforce safe browser collection policy"
```

### Task 3: Douyin connector

**Files:**
- Create: `src/connectors/douyin/douyin-connector.ts`
- Create: `src/connectors/douyin/douyin-parser.ts`
- Create: `tests/fixtures/douyin/search-results.html`
- Test: `src/connectors/douyin/douyin-parser.test.ts`
- Test: `src/connectors/douyin/douyin-connector.test.ts`

**Interfaces:**
- Consumes: `PlatformConnector`, `SessionManager`, `BrowserPolicy`, and `SearchRequest`.
- Produces: `DouyinConnector` and `parseDouyinSearchCard(element): VideoRecord`.

- [ ] **Step 1: Capture a sanitized fixture through a manually authenticated test session**

Save one search-result page containing three public result cards. Remove cookies, tokens, personal account identifiers, scripts, and unrelated recommendations. Keep title, author link, video link, publication text, hashtags, and visible metrics.

- [ ] **Step 2: Write failing parser tests**

Assert the parser returns platform `douyin`, canonical HTTPS video URL, platform video ID when present, author name and URL, title, hashtags, published time, followers, likes, and comments. Add a second test proving absent metrics become `null`.

- [ ] **Step 3: Implement parser and authenticated search**

Navigate with the encoded query, wait for visible search results, detect page state before parsing, yield cards in visible order, stop at the requested cap, and call the shared delay between page/scroll advances. Never call undocumented private APIs directly.

- [ ] **Step 4: Run fixture and connector-contract tests**

Run: `npm test -- src/connectors/douyin`

Expected: PASS without network access.

- [ ] **Step 5: Perform one manual smoke search and commit**

Search a neutral term with a limit of 3, verify URLs and metrics against the visible page, remove all session data from logs, then commit:

```powershell
git add src/connectors/douyin tests/fixtures/douyin
git commit -m "feat: add douyin search connector"
```

### Task 4: Xiaohongshu connector

**Files:**
- Create: `src/connectors/xiaohongshu/xiaohongshu-connector.ts`
- Create: `src/connectors/xiaohongshu/xiaohongshu-parser.ts`
- Create: `tests/fixtures/xiaohongshu/search-results.html`
- Test: `src/connectors/xiaohongshu/xiaohongshu-parser.test.ts`
- Test: `src/connectors/xiaohongshu/xiaohongshu-connector.test.ts`

**Interfaces:**
- Consumes: `PlatformConnector`, `SessionManager`, `BrowserPolicy`, and `SearchRequest`.
- Produces: `XiaohongshuConnector` and `parseXiaohongshuSearchCard(element): VideoRecord`.

- [ ] **Step 1: Capture and sanitize a three-card fixture**

Preserve only publicly displayed content fields and remove session/user secrets exactly as in the Douyin fixture process.

- [ ] **Step 2: Write failing parser tests**

Assert platform `xiaohongshu`, canonical note/video URL, note ID when present, author data, title/body, hashtags, publication time, followers, likes, comments, and collections. Missing metrics must remain `null`.

- [ ] **Step 3: Implement parser and authenticated search**

Use the shared page-state detector and browser policy. Classify exact query/hashtag matches separately from recommendation matches. Do not yield unsupported non-video note types when the page exposes a reliable content-type marker.

- [ ] **Step 4: Run offline tests and one three-result manual smoke test**

Run: `npm test -- src/connectors/xiaohongshu`

Expected: PASS without network access; manual values match the visible page.

- [ ] **Step 5: Commit**

```powershell
git add src/connectors/xiaohongshu tests/fixtures/xiaohongshu
git commit -m "feat: add xiaohongshu search connector"
```

### Task 5: Live connector integration and recovery UI

**Files:**
- Modify: `electron/ipc/search-ipc.ts`
- Modify: `src/services/search-service.ts`
- Modify: `src/features/search/SearchPage.tsx`
- Create: `src/features/search/SearchRecoveryNotice.tsx`
- Test: `src/services/live-search-recovery.test.ts`
- Test: `src/features/search/SearchRecoveryNotice.test.tsx`

**Interfaces:**
- Consumes: both live connectors and `ConnectorPauseError`.
- Produces: resumable search jobs with `pauseReason`, `resumeCursor`, and per-platform completion state.

- [ ] **Step 1: Write failing recovery tests**

Test that a verification pause persists all prior records, does not start the next platform, exposes a manual `继续` action, and resumes from the saved platform/cursor after account status returns to authenticated.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- src/services/live-search-recovery.test.ts src/features/search/SearchRecoveryNotice.test.tsx`

Expected: FAIL until recovery fields and UI exist.

- [ ] **Step 3: Implement recovery state and diagnostics**

Persist only the platform, cursor, counts, stop reason, page URL without query secrets, and a sanitized selector diagnostic. Never persist page HTML, cookies, headers, or tokens.

- [ ] **Step 4: Verify both platforms and commit**

Run: `npm test && npm run typecheck && npm run build`

```powershell
git add electron/ipc/search-ipc.ts src/services src/features/search
git commit -m "feat: integrate resumable live searches"
```

## Phase Acceptance

Manually log in to each platform, run one limit-3 search per platform, run one combined search, force a logout, cancel a running search, and verify no sensitive data appears in logs. Record public test terms, timestamps, result counts, and pass/fail only in `docs/verification/platform-connectors.md`.
