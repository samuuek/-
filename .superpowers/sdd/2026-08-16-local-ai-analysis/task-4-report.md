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

## Review fix round 1

- The production resolver now fails closed unless navigation finishes on the exact official HTTPS video route and platform identity. Redirects are rejected before reading page content; login, verification, and explicit unsupported states are checked before visible evidence. Caption/body/video evidence additionally requires positive layout area, visible ancestors, and `checkVisibility` when available. Persisted video body remains metadata-only prompt evidence and is never promoted to recognized text.
- Analysis start now carries a strict `{ videoKey, allowLocalAudio }` request. The UI defaults the clearly labelled `仅本次临时处理声音` option off. When enabled, production may capture only a visible, currently playing page video through `captureStream`/`MediaRecorder`, with duration/size/abort limits into the existing app-owned temporary lease; it never downloads or permanently saves platform media.
- Local ASR activates only when fixed `userData/local-ai/asr/radar-asr.exe` and `model.bin` resolve to regular contained files. The sidecar receives the model path explicitly. Windows termination invokes only `%SystemRoot%/System32/taskkill.exe` with fixed `/PID <validated child pid> /T /F` arguments, `shell:false`, a bounded wait, and confirmation of both helper and exact child exits. Missing assets degrade honestly to metadata-only with an installation warning.
- Deterministic mocks require all three gates: unpackaged app, explicit `--mock-connectors`, and an absolute `*-user-data` directory contained under the workspace's Playwright `test-results` root. Packaged builds always use production/fail-closed wiring.
- The analysis page subscribes before reconciling main-process status, reattaches only a matching running task and its phase, consumes a matching terminal event that arrived during navigation, and then loads history without allowing stale history to overwrite an active retry. A different video's active task is shown as blocked and is never adopted.

### Round 1 TDD and verification evidence

- Initial RED: four missing production modules plus 17 behavioral failures reproduced untrusted stored-body transcripts, absent opt-in media capture/ASR wiring, permissive mock mode, legacy start IPC, and automatic/stale renderer workflow behavior.
- Focused GREEN: 10 files, 60 tests passed. Browser-executed MediaRecorder coverage verifies actual visible playback bytes, and fail-closed ordering assertions prove redirects are not read and page-state content is checked before evidence collection.
- Full workspace Vitest: 47 files, 594 tests passed.
- TypeScript typecheck: passed.
- Production build and compiled SQLite runtime: passed; runtime test loaded the built database and migrations 001–006.
- Electron Playwright E2E: 4/4 passed, including analysis cancel, empty temporary lease root, opted-in ASR retry, caption/ASR/metadata acceptance, restart, and history restoration. The final post-hardening rerun again passed all four test bodies; Playwright then reported a worker-teardown timeout after earlier deliberately fail-closed production-mode launches, matching the repository's documented Windows runner limitation.

## Review fix round 2

- Analysis detail pages now use a dedicated `detectAnalysisEvidencePageState` contract instead of the search-oriented page classifier. Verification and login signals have highest priority, followed by explicit unsupported and detail-empty states. Only the exact official Douyin `/video/{id}` or Xiaohongshu `/explore/{id}` route with visible caption/body/video evidence and no visible skeleton can become `content`; every other terminal state fails closed to metadata-only.
- Detail evidence no longer accepts the generic page `main` shell as body text. Platform detail selectors cover visible Douyin captions and Xiaohongshu note bodies, while the existing positive-area, ancestor-style, and `checkVisibility` requirements still apply.
- An official SPA shell receives a short, abort-aware hydration window. URL, title, page text, evidence, and skeleton state are captured in one coherent browser-context snapshot and raced against one absolute deadline and the caller's abort signal. Pending navigation/inspection is bounded, late evidence is discarded, and the page is closed. Persistent shells, route changes, empty pages, unsupported pages, and navigation errors return no trusted caption/body/playback evidence.
- Detail routes require one nonempty decoded path segment. ID-less URL fallbacks must still be exact platform detail paths, while malformed platform IDs containing raw or encoded separators fail closed.

### Round 2 TDD and verification evidence

- Initial RED: one missing dedicated-state suite plus three resolver failures reproduced shell text promoted to trusted body, no bounded hydration retry, and ignored abort during hydration. Additional RED cycles proved the Xiaohongshu detail selector, inspection deadline, coherent route/safety snapshot, permanently pending inspection deadline/abort, ID-less generic routes, and raw/encoded separator rejection.
- Focused GREEN: 3 files, 70 tests passed, including Douyin/Xiaohongshu content fixtures, empty/unsupported/shell states, login/verification priority, wrong and malformed routes, shell-to-content hydration, pending-operation timeout, and abort.
- Serialized full workspace Vitest: 48 files, 613 tests passed.
- TypeScript typecheck, production build, and compiled SQLite runtime: passed.
- Electron Playwright E2E: 4/4 passed cleanly in 29.7 seconds.
