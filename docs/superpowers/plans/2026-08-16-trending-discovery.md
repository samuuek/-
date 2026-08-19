# Trending Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a recent-hot discovery page that ranks topics and videos across all platforms, one platform, or the current search topic, with configurable time windows and Top 5/10/20 output.

**Architecture:** A pure ranking module normalizes engagement and freshness within one candidate batch; a trending service combines normal visible hot/discovery data from existing connectors with locally stored current-topic results. Snapshots are persisted for reproducibility, while React renders separate iOS-style topic and video card groups.

**Tech Stack:** TypeScript, Zod, SQLite, React, Vitest, Testing Library, existing Playwright platform sessions

## Global Constraints

- Default scope is all platforms, default time window is 7 days, and default count is 5 topics plus 5 videos.
- Supported time windows are 24 hours, 7 days, 30 days, and an explicit custom date range.
- Supported counts are 5, 10, and 20.
- Supported scopes are all platforms, Douyin, Xiaohongshu, and current search topic.
- Heat combines normalized likes, comments, like/follower ratio, and freshness inside the same candidate batch.
- Missing metrics reduce data completeness and weight; they are never invented or converted to zero.
- Global discovery reads only hot/discovery content visible through the normal authenticated platform webpage.
- Verification or risk-control pages pause immediately and require manual user action.

---

## File Structure

- `src/domain/trending.ts`: trending request, topic, video, score, and completeness types.
- `src/services/trending-ranking.ts`: deterministic normalization and ranking.
- `src/services/trending-service.ts`: connector/local-result orchestration and snapshot persistence.
- `src/connectors/trending-connector.ts`: shared live discovery contract.
- `src/connectors/douyin/douyin-trending.ts`: Douyin visible hot/discovery adapter.
- `src/connectors/xiaohongshu/xiaohongshu-trending.ts`: Xiaohongshu visible hot/discovery adapter.
- `electron/db/trending-repository.ts`: snapshot storage and retrieval.
- `electron/ipc/trending-ipc.ts`: typed discovery IPC.
- `src/features/trending/TrendingPage.tsx`: page composition.
- `src/features/trending/TrendingControls.tsx`: scope, window, dates, and count.
- `src/features/trending/TopicCard.tsx`: topic metrics and `搜索该话题`.
- `src/features/trending/TrendingVideoCard.tsx`: video metrics, provenance, and analysis action.

### Task 1: Deterministic heat score and completeness

**Files:**
- Create: `src/domain/trending.ts`
- Create: `src/services/trending-ranking.ts`
- Test: `src/services/trending-ranking.test.ts`

**Interfaces:**
- Produces: `TrendingRequest`, `TrendingTopic`, `TrendingVideo`, `DataCompleteness`, `rankTrendingVideos(candidates, now)`, and `aggregateTrendingTopics(videos)`.

- [ ] **Step 1: Write failing ranking tests**

```ts
it("ranks fresh, high-engagement videos deterministically", () => {
  const ranked = rankTrendingVideos(candidates, new Date("2026-08-16T00:00:00Z"));
  expect(ranked.map((item) => item.videoKey)).toEqual(["douyin:a", "xiaohongshu:b", "douyin:c"]);
  expect(ranked[0].rank).toBe(1);
  expect(ranked[0].heatScore).toBeGreaterThan(ranked[1].heatScore);
});

it("reduces completeness instead of inventing missing metrics", () => {
  const [ranked] = rankTrendingVideos([missingFollowersCandidate], new Date("2026-08-16T00:00:00Z"));
  expect(ranked.likeFollowerRatio).toBeNull();
  expect(ranked.completeness).toEqual({ available: 3, expected: 4, ratio: 0.75 });
});
```

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- src/services/trending-ranking.test.ts`

Expected: FAIL because trending modules do not exist.

- [ ] **Step 3: Implement exact scoring**

For each available metric, calculate min-max normalization within the batch. Compute `engagement = 0.45 * likes + 0.25 * comments + 0.20 * likeFollowerRatio + 0.10 * freshness`, then divide the sum by the weights of available metrics so missing data is not treated as zero. Freshness is `max(0, 1 - ageHours/windowHours)`. Resolve equal scores by newer publication time, then stable video key.

- [ ] **Step 4: Implement topic aggregation**

Normalize hashtags by trimming whitespace, removing one leading `#`, and case-folding Latin text. Aggregate related video count and total visible interactions. A topic's score is the mean of its top three video heat scores plus `0.05 * log1p(relatedVideoCount)`, with stable name ordering for ties.

- [ ] **Step 5: Run tests and commit**

Run: `npm test -- src/services/trending-ranking.test.ts`

```powershell
git add src/domain/trending.ts src/services/trending-ranking.ts src/services/trending-ranking.test.ts
git commit -m "feat: rank recent trending topics and videos"
```

### Task 2: Trending snapshots and orchestration

**Files:**
- Create: `electron/db/trending-repository.ts`
- Create: `src/connectors/trending-connector.ts`
- Create: `src/services/trending-service.ts`
- Test: `electron/db/trending-repository.test.ts`
- Test: `src/services/trending-service.test.ts`

**Interfaces:**
- Produces: `TrendingConnector.discover(request, signal): AsyncIterable<VideoRecord>`, `TrendingRepository.saveSnapshot(snapshot)`, `.getLatest(request)`, and `TrendingService.discover(request, signal, onProgress)`.

- [ ] **Step 1: Write failing repository and service tests**

Test the approved defaults, Top 5 slicing after ranking, Top 10/20 options, all-platform merge, single-platform routing, current-topic routing from locally stored search results, snapshot reproducibility, and abort behavior.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- electron/db/trending-repository.test.ts src/services/trending-service.test.ts`

- [ ] **Step 3: Implement request schema and snapshots**

Use `scope: "all" | Platform | "current-topic"`, `window: "24h" | "7d" | "30d" | "custom"`, `startAt`, `endAt`, `limit: 5 | 10 | 20`, and optional `searchJobId`. Persist raw metric references, computed score, rank, completeness, connector version, and capture time.

- [ ] **Step 4: Implement service routing**

For current-topic scope, query videos from the selected search job. For live scopes, run selected trending connectors serially under the shared browser policy. Rank only after all available candidates are collected; preserve partial snapshots if one platform pauses.

- [ ] **Step 5: Run tests and commit**

Run: `npm test -- electron/db/trending-repository.test.ts src/services/trending-service.test.ts`

```powershell
git add electron/db/trending-repository.ts src/connectors/trending-connector.ts src/services/trending-service.ts
git commit -m "feat: persist and orchestrate trending discovery"
```

### Task 3: Platform-visible discovery adapters

**Files:**
- Create: `src/connectors/douyin/douyin-trending.ts`
- Create: `src/connectors/xiaohongshu/xiaohongshu-trending.ts`
- Create: `tests/fixtures/douyin/trending.html`
- Create: `tests/fixtures/xiaohongshu/trending.html`
- Test: `src/connectors/douyin/douyin-trending.test.ts`
- Test: `src/connectors/xiaohongshu/xiaohongshu-trending.test.ts`

**Interfaces:**
- Consumes: authenticated `SessionManager`, `BrowserPolicy`, and `TrendingRequest`.
- Produces: two `TrendingConnector` implementations.

- [ ] **Step 1: Capture sanitized visible discovery fixtures**

Use manually authenticated test sessions. Keep only public topic/video cards and visible metrics. Remove scripts, cookies, request headers, tokens, personal account identifiers, and unrelated feed content.

- [ ] **Step 2: Write failing fixture parser tests**

Assert title, hashtags, platform, author, publication time, visible metrics, original link, and stable identity. Assert verification fixtures throw `ConnectorPauseError("verification-required")` and absent values remain `null`.

- [ ] **Step 3: Implement visible-page discovery**

Navigate only to the platform's normal hot/discovery surface available to the logged-in user. Apply the shared serial delay and cap. Do not call undocumented private APIs, bypass personalized access controls, or infer metrics not shown in the page.

- [ ] **Step 4: Run offline tests and limit-3 manual smoke tests**

Run: `npm test -- src/connectors/douyin/douyin-trending.test.ts src/connectors/xiaohongshu/xiaohongshu-trending.test.ts`

- [ ] **Step 5: Commit**

```powershell
git add src/connectors/douyin/douyin-trending.ts src/connectors/xiaohongshu/xiaohongshu-trending.ts tests/fixtures
git commit -m "feat: discover visible platform trends"
```

### Task 4: iOS-style trending page and actions

**Files:**
- Create: `electron/ipc/trending-ipc.ts`
- Modify: `electron/preload.ts`
- Create: `src/features/trending/TrendingPage.tsx`
- Create: `src/features/trending/TrendingControls.tsx`
- Create: `src/features/trending/TopicCard.tsx`
- Create: `src/features/trending/TrendingVideoCard.tsx`
- Test: `src/features/trending/TrendingPage.test.tsx`
- Test: `e2e/trending-workflow.spec.ts`

**Interfaces:**
- Produces: `window.radar.trending.discover(request)`, `.cancel(jobId)`, `.latest(request)`, and `.onProgress(listener)`.

- [ ] **Step 1: Write failing page tests**

Test default 7-day/all-platform/Top-5 controls, five topic cards, five video cards, 5/10/20 selection, custom date validation, `搜索该话题` navigation with prefilled hashtag, original-link action, and `拆解视频` selection.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- src/features/trending/TrendingPage.test.tsx`

- [ ] **Step 3: Implement separate topic and video card sections**

Keep cards single-column on narrow screens and no more than two columns on wide screens. Every topic card shows rank, topic, platform coverage, related count, total interactions, trend, and completeness. Every video card reuses the approved search-card hierarchy and adds rank and heat score.

- [ ] **Step 4: Add end-to-end actions test**

With mock trending connectors, discover Top 5, switch to 10, click one topic into search, return, open one original video link in the external browser, and open one video analysis page.

- [ ] **Step 5: Verify and commit**

Run: `npm test && npm run typecheck && npm run test:e2e`

```powershell
git add electron/ipc/trending-ipc.ts electron/preload.ts src/features/trending e2e/trending-workflow.spec.ts
git commit -m "feat: add recent-hot discovery page"
```

## Phase Acceptance

Verify all four scopes, all four time options, all three result counts, stable ranking, missing-data completeness, topic-to-search navigation, video links, analysis action, cancellation, one-platform pause, and snapshot history. Record results in `docs/verification/trending-discovery.md`.
