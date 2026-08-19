# Desktop Search Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an installable Electron desktop foundation with local persistence, configurable low-follower/high-like filtering, mock platform search, and the approved iOS-style result cards.

**Architecture:** Electron owns native windows, secure IPC, and SQLite access; React renders the interface; a platform-neutral search service consumes connector contracts and writes normalized data through repositories. This phase uses a deterministic mock connector so the complete search workflow is testable before live platform automation is introduced.

**Tech Stack:** Electron, React, TypeScript, Vite, Vitest, Testing Library, Playwright, better-sqlite3, Zod

## Global Constraints

- Target Windows 10 and Windows 11.
- Keep account sessions, history, database, and analyses on the local computer.
- Never store account passwords or SMS verification codes.
- Default filters are followers ≤ 50,000, likes ≥ 10,000, like/follower ratio ≥ 30%, and published within 90 days.
- Default result limit is 50 per selected platform.
- Results use a single-column iOS-style card list with 10, 20, or 50 items per page.
- Missing values remain missing; do not substitute zero or estimates.
- Video identity is platform plus platform video ID, with canonical URL as fallback.

---

## File Structure

- `package.json`: application scripts and dependency manifest.
- `electron/main.ts`: Electron lifecycle and window creation only.
- `electron/preload.ts`: narrow typed IPC bridge exposed as `window.radar`.
- `electron/ipc/search-ipc.ts`: search-related IPC registration.
- `electron/db/database.ts`: SQLite connection and migration entry point.
- `electron/db/migrations/001-initial.sql`: initial local schema.
- `electron/db/video-repository.ts`: video, author, metric, and search-job persistence.
- `src/domain/video.ts`: normalized domain types and stable identifiers.
- `src/domain/filters.ts`: filter schema, defaults, and pure matching logic.
- `src/connectors/platform-connector.ts`: contract implemented by all platform connectors.
- `src/connectors/mock-connector.ts`: deterministic development connector.
- `src/services/search-service.ts`: job orchestration, normalization, deduplication, and progress.
- `src/features/search/SearchPage.tsx`: search composition root.
- `src/features/search/SearchControls.tsx`: query, platform, numeric, and date controls.
- `src/features/search/ResultCard.tsx`: approved iOS-style video card.
- `src/features/search/ResultList.tsx`: sorting, selection, and pagination.
- `src/features/search/search-store.ts`: frontend search state and IPC calls.
- `src/styles/app.css`: app-specific macOS/iOS visual tokens and responsive rules.
- `tests/fixtures/videos.ts`: stable sample records shared by tests.

### Task 1: Electron + React application shell

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vite.config.ts`
- Create: `electron/main.ts`
- Create: `electron/preload.ts`
- Create: `src/main.tsx`
- Create: `src/app/App.tsx`
- Create: `src/test/setup.ts`
- Test: `src/app/App.test.tsx`

**Interfaces:**
- Consumes: none.
- Produces: `window.radar` bridge placeholder and a renderable `App` component.

- [ ] **Step 1: Scaffold the package and test configuration**

Create scripts for `dev`, `build`, `test`, `typecheck`, and `test:e2e`. Install Electron, React, TypeScript, Vite, Vitest, Testing Library, Playwright, `better-sqlite3`, and `zod`; commit the generated lockfile.

Run:

```powershell
npm install electron react react-dom better-sqlite3 zod
npm install --save-dev typescript vite @vitejs/plugin-react vitest jsdom @testing-library/react @testing-library/jest-dom @testing-library/user-event @playwright/test electron-builder concurrently wait-on @types/node @types/react @types/react-dom @types/better-sqlite3
```

- [ ] **Step 2: Write the failing application-shell test**

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App", () => {
  it("shows the product name and search navigation", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "视频灵感雷达" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "主导航" })).toBeVisible();
    expect(screen.getByRole("link", { name: "热门发现" })).toBeVisible();
    expect(screen.getByRole("link", { name: "主题搜索" })).toBeVisible();
  });
});
```

- [ ] **Step 3: Run the test and verify the expected failure**

Run: `npm test -- src/app/App.test.tsx`

Expected: FAIL because `App` does not exist.

- [ ] **Step 4: Implement the minimal secure shell**

`electron/main.ts` must create one `BrowserWindow` with `contextIsolation: true`, `nodeIntegration: false`, and the compiled preload path. `src/app/App.tsx` must render a native `<nav aria-label="主导航">` with links for 热门发现、主题搜索、收藏视频、历史任务、导出记录、平台与模型设置.

- [ ] **Step 5: Verify shell tests, type checking, and production build**

Run:

```powershell
npm test -- src/app/App.test.tsx
npm run typecheck
npm run build
```

Expected: all commands exit 0.

- [ ] **Step 6: Commit the shell**

```powershell
git add package.json package-lock.json tsconfig.json vite.config.ts electron src
git commit -m "feat: scaffold desktop application shell"
```

### Task 2: Domain model and low-follower/high-like filter

**Files:**
- Create: `src/domain/video.ts`
- Create: `src/domain/filters.ts`
- Test: `src/domain/filters.test.ts`
- Create: `tests/fixtures/videos.ts`

**Interfaces:**
- Consumes: none.
- Produces: `Platform`, `VideoRecord`, `SearchFilters`, `DEFAULT_FILTERS`, `calculateLikeFollowerRatio()`, `matchesSearchFilters()`, and `videoStableKey()`.

- [ ] **Step 1: Write failing filter and identity tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_FILTERS, calculateLikeFollowerRatio, matchesSearchFilters } from "./filters";
import { videoStableKey } from "./video";
import { qualifyingVideo, missingFollowersVideo } from "../../tests/fixtures/videos";

describe("low-follower/high-like filtering", () => {
  it("uses the approved defaults", () => {
    expect(DEFAULT_FILTERS).toMatchObject({ maxFollowers: 50_000, minLikes: 10_000, minLikeFollowerRatio: 0.3, publishedWithinDays: 90 });
  });

  it("matches a qualifying record and rejects missing follower data", () => {
    expect(matchesSearchFilters(qualifyingVideo, DEFAULT_FILTERS, new Date("2026-08-16T00:00:00Z"))).toBe(true);
    expect(matchesSearchFilters(missingFollowersVideo, DEFAULT_FILTERS, new Date("2026-08-16T00:00:00Z"))).toBe(false);
  });

  it("never invents a ratio", () => {
    expect(calculateLikeFollowerRatio(12_000, null)).toBeNull();
    expect(calculateLikeFollowerRatio(12_000, 0)).toBeNull();
  });

  it("uses platform and video id as the stable key", () => {
    expect(videoStableKey(qualifyingVideo)).toBe("douyin:video-001");
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- src/domain/filters.test.ts`

Expected: FAIL with unresolved domain modules.

- [ ] **Step 3: Implement the exact domain contracts**

```ts
export type Platform = "douyin" | "xiaohongshu";

export interface VideoRecord {
  platform: Platform;
  platformVideoId: string | null;
  canonicalUrl: string;
  authorPlatformId: string | null;
  authorName: string;
  authorUrl: string;
  title: string;
  body: string | null;
  contentType: string | null;
  hashtags: string[];
  publishedAt: string | null;
  followers: number | null;
  likes: number | null;
  comments: number | null;
  collections: number | null;
  shares: number | null;
  capturedAt: string;
}

export interface SearchFilters {
  platforms: Platform[];
  maxFollowers: number | null;
  minLikes: number | null;
  minLikeFollowerRatio: number | null;
  publishedWithinDays: number | null;
  perPlatformLimit: number;
}
```

Implement the four pure functions without mutating input records. A missing value must fail only the filter that requires that value.

- [ ] **Step 4: Run unit tests**

Run: `npm test -- src/domain/filters.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the domain model**

```powershell
git add src/domain tests/fixtures
git commit -m "feat: define video filtering domain"
```

### Task 3: SQLite migrations and repositories

**Files:**
- Create: `electron/db/database.ts`
- Create: `electron/db/migrations/001-initial.sql`
- Create: `electron/db/video-repository.ts`
- Test: `electron/db/video-repository.test.ts`

**Interfaces:**
- Consumes: `VideoRecord` from `src/domain/video.ts`.
- Produces: `openDatabase(filePath: string): Database.Database` and `VideoRepository` methods `upsertVideo(record)`, `listVideos(query)`, `createSearchJob(input)`, `updateSearchJobProgress(id, progress)`, and `completeSearchJob(id, status)`.

- [ ] **Step 1: Write failing repository tests with a temporary database**

```ts
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./database";
import { VideoRepository } from "./video-repository";
import { qualifyingVideo } from "../../tests/fixtures/videos";

describe("VideoRepository", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-db-"));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("updates metrics without duplicating a video", () => {
    const db = openDatabase(join(dir, "radar.sqlite"));
    const repository = new VideoRepository(db);
    repository.upsertVideo(qualifyingVideo);
    repository.upsertVideo({ ...qualifyingVideo, likes: 130_000, capturedAt: "2026-08-16T12:00:00Z" });
    expect(repository.listVideos({ limit: 20, offset: 0 })).toHaveLength(1);
    expect(repository.listVideos({ limit: 20, offset: 0 })[0].likes).toBe(130_000);
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- electron/db/video-repository.test.ts`

Expected: FAIL because the database modules do not exist.

- [ ] **Step 3: Implement migration and transactional upsert**

The migration must create `platform_accounts`, `search_jobs`, `authors`, `videos`, `video_metrics`, `analyses`, `trending_snapshots`, and `exports`. Add unique indexes on `(platform, platform_video_id)` when ID is present and `(platform, canonical_url)` as fallback. Enable `foreign_keys`, `journal_mode = WAL`, and `busy_timeout = 5000` in `openDatabase`.

- [ ] **Step 4: Run repository tests and inspect schema**

Run:

```powershell
npm test -- electron/db/video-repository.test.ts
npm run typecheck
```

Expected: PASS and exit 0.

- [ ] **Step 5: Commit persistence**

```powershell
git add electron/db
git commit -m "feat: persist search jobs and video metrics"
```

### Task 4: Connector contract and search orchestration

**Files:**
- Create: `src/connectors/platform-connector.ts`
- Create: `src/connectors/mock-connector.ts`
- Create: `src/services/search-service.ts`
- Test: `src/services/search-service.test.ts`

**Interfaces:**
- Consumes: `Platform`, `VideoRecord`, `SearchFilters`, and `VideoRepository`.
- Produces: `PlatformConnector`, `SearchRequest`, `SearchProgress`, `SearchService.run(request, signal, onProgress): Promise<SearchSummary>`.

- [ ] **Step 1: Define the connector and progress contracts in a failing service test**

```ts
export interface SearchRequest {
  query: string;
  hashtags: string[];
  filters: SearchFilters;
}

export interface SearchProgress {
  platform: Platform;
  scanned: number;
  matched: number;
  phase: "checking-login" | "searching" | "paused" | "complete";
}

export interface PlatformConnector {
  readonly platform: Platform;
  checkLogin(signal: AbortSignal): Promise<"authenticated" | "expired">;
  search(request: SearchRequest, signal: AbortSignal): AsyncIterable<VideoRecord>;
}
```

Test that two mock connectors run serially, progress is emitted, duplicate records are stored once, and aborting stops before the second platform.

- [ ] **Step 2: Run the service test and verify it fails**

Run: `npm test -- src/services/search-service.test.ts`

Expected: FAIL with unresolved connector and service modules.

- [ ] **Step 3: Implement the deterministic mock connector and service**

The mock connector must yield fixture records in a known order. `SearchService` must validate a non-empty query or hashtag, cap each connector at `perPlatformLimit`, process connectors serially, calculate filters with the job start time, persist every scanned record, and count only matching records in the summary.

- [ ] **Step 4: Run orchestration tests**

Run: `npm test -- src/services/search-service.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit search orchestration**

```powershell
git add src/connectors src/services
git commit -m "feat: orchestrate platform-neutral searches"
```

### Task 5: Secure IPC and approved iOS-style search interface

**Files:**
- Create: `electron/ipc/search-ipc.ts`
- Modify: `electron/preload.ts`
- Modify: `electron/main.ts`
- Create: `src/types/radar-api.d.ts`
- Create: `src/features/search/search-store.ts`
- Create: `src/features/search/SearchPage.tsx`
- Create: `src/features/search/SearchControls.tsx`
- Create: `src/features/search/ResultCard.tsx`
- Create: `src/features/search/ResultList.tsx`
- Create: `src/styles/app.css`
- Test: `src/features/search/SearchPage.test.tsx`
- Test: `e2e/search-workflow.spec.ts`

**Interfaces:**
- Consumes: `SearchRequest`, `SearchProgress`, `VideoRecord`, and `SearchService`.
- Produces: `window.radar.search.start(request)`, `.cancel(jobId)`, `.listResults(query)`, and `.onProgress(listener)`.

- [ ] **Step 1: Write failing UI tests for filters and result cards**

```tsx
it("shows approved defaults and a complete result card", async () => {
  render(<SearchPage />);
  expect(screen.getByLabelText("最大粉丝数")).toHaveValue(50_000);
  expect(screen.getByLabelText("最小点赞数")).toHaveValue(10_000);
  expect(screen.getByLabelText("最小赞粉比")).toHaveValue(30);
  expect(await screen.findByText("拒绝无效加班的三句话")).toBeVisible();
  expect(screen.getByText("1.8万")).toBeVisible();
  expect(screen.getByRole("link", { name: "打开原视频" })).toHaveAttribute("href", expect.stringMatching(/^https:/));
  expect(screen.getByRole("button", { name: "拆解视频" })).toBeEnabled();
});
```

- [ ] **Step 2: Run the UI test and verify it fails**

Run: `npm test -- src/features/search/SearchPage.test.tsx`

Expected: FAIL because search components do not exist.

- [ ] **Step 3: Implement the narrow IPC bridge and interface**

Expose only serializable request/result objects through `contextBridge`. Validate every IPC request with Zod in the main process. The search page must include platform login status, query and hashtag input, all approved filters, progress, pause/cancel, sorting, selection, 10/20/50 page size, pagination, and single-column cards. Missing metrics render `暂无数据`.

- [ ] **Step 4: Add the Electron end-to-end search test**

```ts
import { test, expect, _electron as electron } from "@playwright/test";

test("searches mock data and paginates cards", async () => {
  const app = await electron.launch({ args: [".", "--mock-connectors"] });
  const page = await app.firstWindow();
  await page.getByLabel("主题或 #话题").fill("职场成长 #工作汇报");
  await page.getByRole("button", { name: "开始搜索" }).click();
  await expect(page.getByText(/找到 \d+ 条/)).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(10);
  await app.close();
});
```

- [ ] **Step 5: Verify the whole foundation**

Run:

```powershell
npm test
npm run typecheck
npm run build
npm run test:e2e
```

Expected: all commands exit 0.

- [ ] **Step 6: Commit the complete foundation**

```powershell
git add electron src e2e
git commit -m "feat: add desktop search workflow"
```

## Phase Acceptance

Run `npm run dev`, search `职场成长 #工作汇报` with mock connectors, change all filters, sort results, select cards, switch page size, cancel a second search, restart the app, and verify the first job remains in local history. Record the result in `docs/verification/desktop-search-foundation.md` and commit it with `git commit -am "docs: verify desktop search foundation"`.
