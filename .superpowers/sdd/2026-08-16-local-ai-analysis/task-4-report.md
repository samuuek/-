# Task 4 report: Local video analysis workflow

## Outcome

Implemented the renderer-to-main local analysis workflow from a selected search or trending video. The page presents the original source first, keeps recognized text separate from AI interpretation, supports cancellation/retry/history, and restores persisted analyses after restart.

## TDD evidence

- Initial IPC/preload RED: 5 failures because renderer-safe `start`, `retry`, `status`, `history`, and progress channels did not exist and the old bridge exposed raw model prompts.
- Initial UI RED: the analysis page did not exist and Search/Trending still rendered placeholder handoffs.
- Resolver RED: production did not bind the selected authenticated page's visible public evidence to `TranscriptService`.
- E2E RED iterations exposed stale placeholder assertions, fixture ordering, and ambiguous text locators; each was narrowed before rerunning the same acceptance flow.

## Implementation

- Strict trusted IPC exposes health/models plus `start(videoKey)`, `cancel(taskId)`, `retry(analysisId)`, `status()`, `history(videoKey)`, and removable progress events. Arity and payloads are runtime validated; only one task runs at once.
- One workflow task ID now crosses IPC, transcript acquisition, local model generation, cancellation, and progress events. Raw prompts and model failures never cross the renderer bridge.
- Lifecycle phases are `preparing`, `transcribing`, `analyzing`, `complete`, `failed`, and `cancelled`. Shutdown aborts and drains the active service task.
- Retry resolves a validated persisted analysis ID back to its immutable video row identity. Repository `findAnalysisById` returns only validated stored JSON.
- Production wiring connects `ModelRuntime`, a selected-page `TranscriptSourceResolver`, `TranscriptService`, `AnalysisService`, and `VideoRepository`. The resolver permits only matching official HTTPS hosts, reads bounded visible DOM text, closes its page, enables no audio capture, and fails closed to metadata-only.
- Mock wiring deterministically covers caption, opted-in local ASR, and metadata-only modes with an abort-aware fake model. It uses no network, download, or private platform API.
- Expired app-owned media leases are awaited during startup. Cancellation and normal ASR disposal leave the lease root empty in E2E.
- Search and Trending enter analysis only after the user clicks a selected video's `拆解视频`. Existing history is displayed instead of automatically starting new work.
- The iOS-style page shows platform/author/title/original link first, then recognized source evidence, then independent summary, hook, structure, source, viral-factor, and reusable-formula cards. Each copy button copies only its card.
- Metadata-only analyses explicitly say `未获得完整脚本` and cannot present an inferred script as source text.
- Model absence/failure is isolated to analysis; search, trending, and persisted export-oriented result flows remain available.

## Verification

- Final focused gate: 10 files, 83 tests passed, including compiled database runtime.
- Full workspace Vitest: 43 files, 566 tests passed in serialized mode. The parallel run's only failure was the pre-existing nested-build test's 15-second load timeout; its dedicated and serialized runs passed.
- TypeScript typecheck: passed.
- Production build: passed and copied migrations 001–006.
- Electron Playwright E2E: 4/4 passed. Analysis acceptance cancels midway, retries to completion, verifies caption/ASR/metadata fixtures, confirms an empty temporary lease root, restarts the app, and restores analysis history.
- Search completion/restart, search recovery, and trending safe-action E2E remained green.

## Security and scope

- No real platform download, private API, credential, prompt, temporary path, or invalid raw model response is exposed or persisted.
- External links remain delegated through the existing official-host window security policy.
- Task 2 transcript/media/ASR implementations were not modified.
