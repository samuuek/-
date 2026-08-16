# Desktop Search Foundation Verification

Verified on 2026-08-16 in the Windows implementation worktree.

## Scope

This acceptance run uses only `--mock-connectors`. It verifies the Electron shell, typed IPC, local SQLite persistence, filter/result correctness, interaction state, cancellation, and restart recovery. It does **not** claim live Douyin/Xiaohongshu login, page scraping, network behavior, or platform compatibility.

## Commands

```powershell
npm test
npm run typecheck
npm run build
npm run test:e2e
```

The E2E command launches Electron twice against one Playwright-isolated user-data directory. The test database never touches normal application user data.

## Observed acceptance workflow

The automated Electron workflow `e2e/search-workflow.spec.ts` performed these user-visible actions:

1. Entered `职场成长 #工作汇报`.
2. Changed all numeric/date filters used by the foundation:
   - 最大粉丝数: `40000`
   - 最小点赞数: `15000`
   - 最小赞粉比: `40%`
   - 发布时间: `近 30 天`
   - 单平台上限: `12`
   - Both mock platforms remained selected.
3. Started the search and observed exactly `找到 24 条`; the first page rendered 10 single-column cards.
4. Changed sorting to `发布时间`.
5. Selected the first result and observed `已选择 1 条`.
6. Changed page size to 20, observed 20 cards, advanced to page 2, and observed 4 cards.
7. Started `第二次搜索 #取消验证`, waited until at least 10 records were scanned, clicked `取消搜索`, and observed `搜索已取消，已保留当前结果`.
8. Closed Electron and inspected the same SQLite database:
   - `search_jobs` count: `2`
   - statuses in order: `completed`, `cancelled`
   - matched `search_job_results`: at least `34` (24 from the completed job plus at least 10 retained from the cancelled job)
9. Restarted Electron with the same user-data directory and observed a non-zero persisted result count with 10 cards restored from the latest cancelled job.

## Result-correctness integration

`electron/ipc/search-ipc.integration.test.ts` uses real SQLite, `VideoRepository`, `SearchService`, `MockConnector`, and registered IPC handlers. Its fixtures include:

- a video persisted before the current job;
- two videos that match the current job;
- one current-job video that is scanned and persisted but fails the follower filter.

The requested current-job page uses `limit: 1`. Observed result: `total: 2`, one returned current match, no earlier-job record, and no current filter failure. This proves count and pagination are based on matched associations for the requested job rather than the global `videos` table.

## Analysis handoff

Clicking `拆解视频` transitions to the foundation's `视频拆解准备` destination. The handoff carries the complete selected `VideoRecord`; the destination exposes its stable key, title, author, and original-video link for the later local-AI phase. No AI execution is claimed or implemented here.

## Limitations retained for later phases

- Platform login indicators are authenticated mock state.
- Mock records are deterministic local fixtures, paced only to make cancellation observable.
- Live connector pause/resume is not implemented; the foundation presents the implemented permanent action honestly as `取消搜索`.
- Local AI analysis is a placeholder destination only.
