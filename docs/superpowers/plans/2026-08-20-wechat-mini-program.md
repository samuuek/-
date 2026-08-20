# 视频灵感雷达微信小程序 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an internal WeChat mini program that independently searches versioned fixture data, enforces a server-side WeChat-user allowlist, and synchronizes favorites in WeChat Cloud Development without depending on a Windows computer.

**Architecture:** Add an isolated `miniapp/` workspace containing a native WeChat TypeScript client, one strict Cloud Development API function, and shared Zod contracts. The cloud function resolves the WeChat identity, hashes it with a server-only pepper, checks the allowlist on every request, and routes to fixture search or user-scoped favorites. A search-adapter boundary prevents any scraper fallback and allows a later, separately approved Douyin official adapter.

**Tech Stack:** WeChat native mini program (TypeScript, WXML, WXSS), WeChat Cloud Development (`wx-server-sdk`), TypeScript, Zod, Vitest, WeChat DevTools.

**Spec:** `docs/superpowers/specs/2026-08-20-wechat-mini-program-design.md`

## Global Constraints

- Runtime must not depend on the Windows Electron application or a developer computer.
- First release is an internal experience build for allowlisted WeChat users.
- Until `video.search` is approved, every search response must be versioned fixture data with `dataMode: "fixture"`.
- No browser automation, scraping, QR login, cookies, passwords, video download, rehosting, Excel export, AI analysis, or Xiaohongshu support.
- The client never receives WeChat OpenID, cloud credentials, a Douyin secret, or a Douyin access token.
- Every protected cloud request re-resolves identity and re-checks the allowlist.
- Search returns 10 records per page; result cards contain only normalized summaries and an official-content URL.
- Favorites are unique by user, platform, and official content ID and are readable only by their owner.
- Search events and security logs expire after 30 days; favorites remain until the user deletes them.
- The existing desktop and Vercel applications remain unchanged except for root documentation and ignore entries needed by the isolated miniapp workspace.
- Use TDD for every behavior change and commit each task independently after its focused gates pass.

## File Structure

```text
miniapp/
  package.json                       independent scripts and dependencies
  package-lock.json                  locked dependency graph
  tsconfig.json                      shared strict TypeScript config
  vitest.config.ts                   Node/jsdom test projects
  project.config.json                WeChat DevTools project, tourist AppID only
  README.md                          setup, CloudBase collections, experience build
  shared/
    contracts.ts                     strict request/response schemas
    domain.ts                        normalized videos, favorites, errors
  cloudfunctions/api/
    package.json                     deployable cloud-function dependencies
    tsconfig.json                    CommonJS cloud-function build
    index.ts                         production cloud entry only
    src/
      identity.ts                    OPENID hashing and request identity
      repositories.ts                repository interfaces
      account-service.ts             access request and allowlist status
      fixture-search-adapter.ts      deterministic fixture-only search
      search-service.ts              validation, rate limit, event recording
      favorites-service.ts           owner-scoped favorite operations
      privacy-service.ts             user-owned data deletion
      router.ts                      strict operation dispatcher
      cloudbase-adapters.ts          wx-server-sdk database implementations
      safe-logger.ts                 fixed-field diagnostic logger
  miniprogram/
    app.ts / app.json / app.wxss      application bootstrap and tabs
    services/cloud-api.ts            typed wx.cloud.callFunction wrapper
    state/session.ts                 account status and refresh state
    components/video-card/*          normalized result/favorite card
    pages/access/*                   pending/denied access page
    pages/search/*                   keyword search and pagination
    pages/favorites/*                cloud-synchronized favorites
    pages/settings/*                 account, privacy deletion, mode status
  tests/
    in-memory-repositories.ts        deterministic repository doubles
    fixtures/videos.ts               explicitly synthetic records
scripts/
  verify-miniapp-release.mjs         fail-closed static release scan
docs/verification/
  wechat-mini-program.md             automated and user-only acceptance matrix
```

---

### Task 1: Isolated workspace and strict shared contracts

**Files:**
- Create: `miniapp/package.json`
- Create: `miniapp/package-lock.json`
- Create: `miniapp/tsconfig.json`
- Create: `miniapp/vitest.config.ts`
- Create: `miniapp/project.config.json`
- Create: `miniapp/shared/domain.ts`
- Create: `miniapp/shared/contracts.ts`
- Create: `miniapp/shared/contracts.test.ts`
- Modify: `.gitignore`

**Interfaces:**
- Produces: `CloudOperation`, `CloudRequest`, `CloudResponse`, `AccountStatus`, `NormalizedVideo`, `Favorite`, `DataMode`, and strict `parseCloudRequest(input: unknown)`.
- Produces scripts: `npm test`, `npm run typecheck`, and `npm run build` inside `miniapp/`.

- [ ] **Step 1: Write strict-contract failures**

```ts
expect(() => parseCloudRequest({ operation: "search/videos", payload: { keyword: "穿搭", page: 1 }, extra: true })).toThrow();
expect(() => parseCloudRequest({ operation: "search/videos", payload: { keyword: "", page: 1 } })).toThrow();
expect(parseCloudRequest({ operation: "favorites/list", payload: { page: 1 } })).toEqual({
  operation: "favorites/list",
  payload: { page: 1 },
});
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `cd miniapp && npm test -- shared/contracts.test.ts`  
Expected: FAIL because `contracts.ts` does not exist.

- [ ] **Step 3: Implement the workspace and contracts**

Use Zod strict objects and discriminated unions. Define `NormalizedVideo` with exactly `platform`, `contentId`, `title`, `authorName`, `coverUrl`, `officialUrl`, `publishedAt`, `metrics`, and `dataMode`. Accept keywords of 1–50 trimmed Unicode characters and pages of 1–1000. Set `project.config.json` to the non-production `touristappid`; the real AppID is selected through WeChat DevTools private project configuration and is never invented in source.

- [ ] **Step 4: Run focused and type gates**

Run: `cd miniapp && npm test -- shared/contracts.test.ts && npm run typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```text
git add .gitignore miniapp/package.json miniapp/package-lock.json miniapp/tsconfig.json miniapp/vitest.config.ts miniapp/project.config.json miniapp/shared
git commit -m "feat: define mini program contracts"
```

---

### Task 2: WeChat identity, access requests, and allowlist enforcement

**Files:**
- Create: `miniapp/cloudfunctions/api/src/identity.ts`
- Create: `miniapp/cloudfunctions/api/src/repositories.ts`
- Create: `miniapp/cloudfunctions/api/src/account-service.ts`
- Create: `miniapp/cloudfunctions/api/src/account-service.test.ts`
- Create: `miniapp/tests/in-memory-repositories.ts`

**Interfaces:**
- Consumes: `AccountStatus` from Task 1.
- Produces: `hashWechatUser(openId: string, pepper: string): string` using HMAC-SHA-256.
- Produces: `AccountService.getStatus(openId): Promise<AccountStatus>`.
- Produces repository interfaces `AllowedUserRepository` and `AccessRequestRepository`.

- [ ] **Step 1: Write failing identity and authorization tests**

```ts
expect(hashWechatUser("openid-a", "server-pepper")).toMatch(/^[a-f0-9]{64}$/);
expect(hashWechatUser("openid-a", "server-pepper")).not.toContain("openid-a");
expect(await service.getStatus("openid-a")).toMatchObject({ allowed: false, requestState: "pending" });
expect(await service.getStatus("openid-admin")).toMatchObject({ allowed: true, dataMode: "fixture" });
```

- [ ] **Step 2: Run and verify RED**

Run: `cd miniapp && npm test -- cloudfunctions/api/src/account-service.test.ts`  
Expected: FAIL because identity and account service modules do not exist.

- [ ] **Step 3: Implement minimal account service**

Require a non-empty `WECHAT_USER_PEPPER`; fail closed when absent. Persist only the HMAC user ID. For a new non-allowlisted user, create one idempotent `access_requests` record with a random request code and return that code; do not return the HMAC or OpenID. An administrator approves the request in the CloudBase console by moving the server-stored `userId` into `allowed_users`.

- [ ] **Step 4: Verify focused tests and typecheck**

Run: `cd miniapp && npm test -- cloudfunctions/api/src/account-service.test.ts && npm run typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```text
git add miniapp/cloudfunctions/api/src/identity.ts miniapp/cloudfunctions/api/src/repositories.ts miniapp/cloudfunctions/api/src/account-service.ts miniapp/cloudfunctions/api/src/account-service.test.ts miniapp/tests/in-memory-repositories.ts
git commit -m "feat: enforce mini program allowlist"
```

---

### Task 3: Fixture search, pagination, and rate limiting

**Files:**
- Create: `miniapp/tests/fixtures/videos.ts`
- Create: `miniapp/cloudfunctions/api/src/search-adapter.ts`
- Create: `miniapp/cloudfunctions/api/src/fixture-search-adapter.ts`
- Create: `miniapp/cloudfunctions/api/src/search-service.ts`
- Create: `miniapp/cloudfunctions/api/src/search-service.test.ts`

**Interfaces:**
- Consumes: `NormalizedVideo`, strict search request, and repository interfaces.
- Produces: `SearchAdapter.search({ keyword, page, pageSize: 10 }): Promise<SearchPage>`.
- Produces: `SearchService.search(userId, request): Promise<SearchPage>`.

- [ ] **Step 1: Write fixture and rate-limit failures**

```ts
expect((await service.search("user-a", { keyword: "穿搭", page: 1 })).items).toHaveLength(10);
expect((await service.search("user-a", { keyword: "穿搭", page: 1 })).dataMode).toBe("fixture");
await expect(service.search("user-a", { keyword: "穿搭", page: 1 })).rejects.toMatchObject({ code: "RATE_LIMITED" });
expect(events.saved[0]).not.toHaveProperty("openId");
```

- [ ] **Step 2: Run and verify RED**

Run: `cd miniapp && npm test -- cloudfunctions/api/src/search-service.test.ts`  
Expected: FAIL because the search modules do not exist.

- [ ] **Step 3: Implement deterministic fixture search**

Create at least 24 explicitly labeled `SYNTHETIC FIXTURE` records. Normalize the keyword with NFKC and case folding, preserve stable order, return exactly 10 records per page, and expose no hidden live network path. Enforce one search per two seconds and at most 30 searches per rolling hour per HMAC user ID. Record result count, mode, status, duration, and a keyed keyword digest; never log raw OpenID or tokens.

- [ ] **Step 4: Verify tests and typecheck**

Run: `cd miniapp && npm test -- cloudfunctions/api/src/search-service.test.ts && npm run typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```text
git add miniapp/tests/fixtures/videos.ts miniapp/cloudfunctions/api/src/search-adapter.ts miniapp/cloudfunctions/api/src/fixture-search-adapter.ts miniapp/cloudfunctions/api/src/search-service.ts miniapp/cloudfunctions/api/src/search-service.test.ts
git commit -m "feat: search versioned mini program fixtures"
```

---

### Task 4: Owner-scoped favorites and privacy deletion

**Files:**
- Create: `miniapp/cloudfunctions/api/src/favorites-service.ts`
- Create: `miniapp/cloudfunctions/api/src/favorites-service.test.ts`
- Create: `miniapp/cloudfunctions/api/src/privacy-service.ts`
- Create: `miniapp/cloudfunctions/api/src/privacy-service.test.ts`
- Modify: `miniapp/cloudfunctions/api/src/repositories.ts`
- Modify: `miniapp/tests/in-memory-repositories.ts`

**Interfaces:**
- Produces: `FavoritesService.list/add/remove(userId, ...)`.
- Produces: `PrivacyService.clearSearches(userId)` and `clearFavorites(userId)`.
- Produces repository interfaces `FavoritesRepository` and `SearchEventRepository`.

- [ ] **Step 1: Write owner-isolation and idempotency failures**

```ts
const first = await service.add("user-a", video);
const second = await service.add("user-a", video);
expect(second.id).toBe(first.id);
expect(await service.list("user-b", 1)).toEqual({ items: [], page: 1, hasMore: false });
await privacy.clearFavorites("user-a");
expect((await service.list("user-a", 1)).items).toHaveLength(0);
```

- [ ] **Step 2: Run and verify RED**

Run: `cd miniapp && npm test -- cloudfunctions/api/src/favorites-service.test.ts cloudfunctions/api/src/privacy-service.test.ts`  
Expected: FAIL because favorites and privacy services do not exist.

- [ ] **Step 3: Implement owner-scoped services**

Use the unique key `userId|platform|contentId`; ignore any client-supplied owner. Store only normalized video fields from the validated request. Delete operations always include the server-resolved `userId`. Return idempotent success when a favorite is already absent.

- [ ] **Step 4: Verify focused tests and typecheck**

Run: `cd miniapp && npm test -- cloudfunctions/api/src/favorites-service.test.ts cloudfunctions/api/src/privacy-service.test.ts && npm run typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```text
git add miniapp/cloudfunctions/api/src/repositories.ts miniapp/cloudfunctions/api/src/favorites-service.ts miniapp/cloudfunctions/api/src/favorites-service.test.ts miniapp/cloudfunctions/api/src/privacy-service.ts miniapp/cloudfunctions/api/src/privacy-service.test.ts miniapp/tests/in-memory-repositories.ts
git commit -m "feat: synchronize mini program favorites"
```

---

### Task 5: Strict cloud router and production CloudBase adapters

**Files:**
- Create: `miniapp/cloudfunctions/api/package.json`
- Create: `miniapp/cloudfunctions/api/package-lock.json`
- Create: `miniapp/cloudfunctions/api/tsconfig.json`
- Create: `miniapp/README.md`
- Create: `miniapp/cloudfunctions/api/src/safe-logger.ts`
- Create: `miniapp/cloudfunctions/api/src/cloudbase-adapters.ts`
- Create: `miniapp/cloudfunctions/api/src/router.ts`
- Create: `miniapp/cloudfunctions/api/src/router.test.ts`
- Create: `miniapp/cloudfunctions/api/index.ts`
- Create: `miniapp/cloudfunctions/api/index.test.ts`

**Interfaces:**
- Consumes all Task 1–4 contracts and services.
- Produces: `createCloudRouter(dependencies).handle(event, openId): Promise<CloudResponse>`.
- Produces the deployable `main(event, context)` cloud-function entry.

- [ ] **Step 1: Write fail-closed router tests**

```ts
await expect(router.handle({ operation: "search/videos", payload: { keyword: "穿搭", page: 1 } }, "blocked-openid"))
  .resolves.toMatchObject({ ok: false, error: { code: "ACCESS_DENIED" } });
await expect(router.handle({ operation: "unknown", payload: {} }, "allowed-openid"))
  .resolves.toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
expect(logger.lines.join(" ")).not.toMatch(/openid|token|secret/i);
```

- [ ] **Step 2: Run and verify RED**

Run: `cd miniapp && npm test -- cloudfunctions/api/src/router.test.ts cloudfunctions/api/index.test.ts`  
Expected: FAIL because router, adapters, and entry do not exist.

- [ ] **Step 3: Implement router and adapters**

Initialize `wx-server-sdk` with the current environment. Resolve `OPENID` only through `getWXContext()`. Implement allowlist, access-request, favorites, search-event, and configuration repositories with exact collection queries. Create collection TTL/index instructions in `miniapp/README.md`, but make runtime queries correct even before optional indexes exist. The router checks account status before every protected operation and converts internal failures to fixed public error codes.

- [ ] **Step 4: Verify focused, full miniapp, build, and secret scans**

Run: `cd miniapp && npm test && npm run typecheck && npm run build`  
Run: `rg -n "console\.|OPENID|access_token|client_secret|cookie|playwright|puppeteer" miniapp/cloudfunctions/api --glob '!*.test.ts'`  
Expected: tests/type/build PASS; scan has no unsafe logger or scraper path.

- [ ] **Step 5: Commit**

```text
git add miniapp/cloudfunctions/api miniapp/README.md
git commit -m "feat: route trusted mini program requests"
```

---

### Task 6: Client session, access page, and typed cloud bridge

**Files:**
- Create: `miniapp/miniprogram/app.ts`
- Create: `miniapp/miniprogram/app.json`
- Create: `miniapp/miniprogram/app.wxss`
- Create: `miniapp/miniprogram/services/cloud-api.ts`
- Create: `miniapp/miniprogram/services/cloud-api.test.ts`
- Create: `miniapp/miniprogram/state/session.ts`
- Create: `miniapp/miniprogram/state/session.test.ts`
- Create: `miniapp/miniprogram/pages/access/access.ts`
- Create: `miniapp/miniprogram/pages/access/access.json`
- Create: `miniapp/miniprogram/pages/access/access.wxml`
- Create: `miniapp/miniprogram/pages/access/access.wxss`

**Interfaces:**
- Consumes `CloudRequest` and `CloudResponse`.
- Produces `callCloud<T>(request): Promise<T>` and `refreshSession(): Promise<AccountStatus>`.

- [ ] **Step 1: Write bridge and session race failures**

```ts
await expect(callCloud(api, request)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
const slow = session.refresh();
const fast = session.refresh();
fastRequest.resolve(allowedStatus);
slowRequest.resolve(deniedStatus);
await Promise.all([slow, fast]);
expect(session.snapshot.allowed).toBe(true);
```

- [ ] **Step 2: Run and verify RED**

Run: `cd miniapp && npm test -- miniprogram/services/cloud-api.test.ts miniprogram/state/session.test.ts`  
Expected: FAIL because client modules do not exist.

- [ ] **Step 3: Implement client bootstrap and access page**

Call `wx.cloud.init` without embedding a secret. Validate every cloud result with shared response schemas. Use a monotonically increasing request generation so stale account responses cannot replace newer state. The access page shows only the safe request code and retry button.

- [ ] **Step 4: Verify tests, typecheck, and build**

Run: `cd miniapp && npm test -- miniprogram/services/cloud-api.test.ts miniprogram/state/session.test.ts && npm run typecheck && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit**

```text
git add miniapp/miniprogram/app.* miniapp/miniprogram/services miniapp/miniprogram/state miniapp/miniprogram/pages/access
git commit -m "feat: bootstrap authorized mini program session"
```

---

### Task 7: Search page and normalized video cards

**Files:**
- Create: `miniapp/miniprogram/components/video-card/video-card.ts`
- Create: `miniapp/miniprogram/components/video-card/video-card.json`
- Create: `miniapp/miniprogram/components/video-card/video-card.wxml`
- Create: `miniapp/miniprogram/components/video-card/video-card.wxss`
- Create: `miniapp/miniprogram/pages/search/search.ts`
- Create: `miniapp/miniprogram/pages/search/search.json`
- Create: `miniapp/miniprogram/pages/search/search.wxml`
- Create: `miniapp/miniprogram/pages/search/search.wxss`
- Create: `miniapp/miniprogram/pages/search/search.test.ts`
- Modify: `miniapp/miniprogram/app.json`

**Interfaces:**
- Consumes `callCloud`, session state, `NormalizedVideo`, and `favorites/add`.
- Produces search, next-page loading, official-link open, and optimistic favorite UI with rollback.

- [ ] **Step 1: Write search view-model failures**

```ts
expect(await model.search("穿搭")).toMatchObject({ dataMode: "fixture", items: expect.any(Array) });
expect(model.banner).toBe("测试数据，不代表抖音实时结果");
await model.loadNextPage();
expect(model.items.map(item => item.contentId)).toEqual(expect.arrayContaining(["fixture-11"]));
await expect(model.favorite(video)).rejects.toBeDefined();
expect(model.isFavorite(video.contentId)).toBe(false);
```

- [ ] **Step 2: Run and verify RED**

Run: `cd miniapp && npm test -- miniprogram/pages/search/search.test.ts`  
Expected: FAIL because the search page model does not exist.

- [ ] **Step 3: Implement search UI**

Disable blank and in-flight submissions, preserve the last successful page on errors, deduplicate appended content IDs, and show the fixture banner whenever `dataMode` is `fixture`. The card renders only normalized fields. Open only validated HTTPS Douyin URLs using the platform-supported navigation path; if WeChat cannot directly open the content URL, copy the official URL with an explicit user action rather than embedding an unapproved web view.

- [ ] **Step 4: Verify tests and build**

Run: `cd miniapp && npm test -- miniprogram/pages/search/search.test.ts && npm run typecheck && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit**

```text
git add miniapp/miniprogram/components/video-card miniapp/miniprogram/pages/search miniapp/miniprogram/app.json
git commit -m "feat: search videos in mini program"
```

---

### Task 8: Favorites, settings, and privacy controls

**Files:**
- Create: `miniapp/miniprogram/pages/favorites/favorites.ts`
- Create: `miniapp/miniprogram/pages/favorites/favorites.json`
- Create: `miniapp/miniprogram/pages/favorites/favorites.wxml`
- Create: `miniapp/miniprogram/pages/favorites/favorites.wxss`
- Create: `miniapp/miniprogram/pages/favorites/favorites.test.ts`
- Create: `miniapp/miniprogram/pages/settings/settings.ts`
- Create: `miniapp/miniprogram/pages/settings/settings.json`
- Create: `miniapp/miniprogram/pages/settings/settings.wxml`
- Create: `miniapp/miniprogram/pages/settings/settings.wxss`
- Create: `miniapp/miniprogram/pages/settings/settings.test.ts`
- Modify: `miniapp/miniprogram/app.json`

**Interfaces:**
- Consumes favorites and privacy cloud operations.
- Produces paged favorites, removal with rollback, clear-searches, and clear-favorites confirmations.

- [ ] **Step 1: Write persistence and destructive-action failures**

```ts
await model.load();
expect(model.items[0].contentId).toBe("fixture-01");
await model.remove("favorite-1");
expect(model.items).toHaveLength(0);
await expect(settings.clearFavorites({ confirmed: false })).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
```

- [ ] **Step 2: Run and verify RED**

Run: `cd miniapp && npm test -- miniprogram/pages/favorites/favorites.test.ts miniprogram/pages/settings/settings.test.ts`  
Expected: FAIL because favorites and settings pages do not exist.

- [ ] **Step 3: Implement favorites and privacy pages**

Refresh favorites on page show, preserve prior data on transient errors, and require a native confirmation dialog before destructive calls. Show the current data mode and retention periods. Never expose raw WeChat identifiers or cloud collection IDs in the UI.

- [ ] **Step 4: Run miniapp gates**

Run: `cd miniapp && npm test && npm run typecheck && npm run build`  
Expected: PASS.

- [ ] **Step 5: Commit**

```text
git add miniapp/miniprogram/pages/favorites miniapp/miniprogram/pages/settings miniapp/miniprogram/app.json
git commit -m "feat: manage mini program favorites and privacy"
```

---

### Task 9: Release verification, deployment guide, and experience-build evidence

**Files:**
- Create: `scripts/verify-miniapp-release.mjs`
- Create: `scripts/verify-miniapp-release.test.mjs`
- Create: `docs/verification/wechat-mini-program.md`
- Modify: `miniapp/README.md`
- Modify: `package.json`

**Interfaces:**
- Produces root commands `npm run test:miniapp` and `npm run verify:miniapp`.
- Produces a documented CloudBase collection/index/TTL setup and an explicit user-action checklist for AppID, environment creation, experience members, and Douyin permission application.

- [ ] **Step 1: Write release-policy failures**

```js
assert.throws(() => verifyText("const secret='client_secret_value'"), /secret/i);
assert.throws(() => verifyText("require('playwright')"), /scraper/i);
assert.throws(() => verifyConfig({ dataMode: "douyin-official", approved: false }), /approval/i);
assert.doesNotThrow(() => verifyConfig({ dataMode: "fixture", approved: false }));
```

- [ ] **Step 2: Run and verify RED**

Run: `node --test scripts/verify-miniapp-release.test.mjs`  
Expected: FAIL because the verifier does not exist.

- [ ] **Step 3: Implement release verifier and documentation**

Scan built client and cloud output for raw secrets, OpenID literals, browser automation packages, unapproved live-mode switches, `.env` files, source maps, test fixtures outside the explicit fixture bundle, and non-HTTPS external URLs. Document exact CloudBase collections, indexes, 30-day TTL fields, fixture seeding, access-request approval in the official console, and rollback to fixture mode.

- [ ] **Step 4: Run complete automated gates**

Run: `npm run test:miniapp`  
Run: `npm run verify:miniapp`  
Run: `npm test -- --maxWorkers=1`  
Run: `npm run typecheck`  
Run: `npm run build`  
Expected: miniapp and existing desktop/cloud gates PASS; existing packaged app behavior remains unchanged.

- [ ] **Step 5: Perform user-context experience-build gate**

In WeChat DevTools, select the user's real AppID through private project settings, create/select the Cloud Development environment, deploy the single `api` cloud function, create the documented collections/indexes, upload an experience build, and add the user's test WeChat account. Record each check in `docs/verification/wechat-mini-program.md`. If AppID login, environment creation, or official upload requires the account owner, stop at that exact screen and request only that action; never request passwords or secret keys in chat.

- [ ] **Step 6: Verify offline-PC acceptance**

Close all local development processes and the Windows desktop application. From a phone, open the experience build and verify allowlist status, fixture search, favorite, relaunch, and favorite restoration. Mark real Douyin search as `NEEDS_DOUYIN_APPROVAL` until `video.search` is granted.

- [ ] **Step 7: Commit**

```text
git add package.json package-lock.json scripts/verify-miniapp-release.mjs scripts/verify-miniapp-release.test.mjs miniapp/README.md docs/verification/wechat-mini-program.md
git commit -m "docs: verify mini program experience build"
```

## Final Review Gate

- Run `git status --short` and require no unrelated or untracked files.
- Run `git diff --check` for the complete implementation range.
- Review every production path for scraper imports, embedded credentials, direct database access from the client, owner IDs supplied by the client, and unmarked fixture data.
- Confirm the Windows Electron application still builds and its existing test suite passes.
- Request an independent code review before declaring the internal experience build complete.
- Do not claim real Douyin search until the official permission and live-interface acceptance rows are completed.
