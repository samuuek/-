# Local AI Analysis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add opt-in local transcription and structured video analysis without permanently saving original video or audio.

**Architecture:** A local-model service checks and invokes the configured language model; a transcript service prefers visible captions and only creates a scoped temporary audio lease when normal playback permits local processing. Analysis returns a strict schema that separates recognized source text from AI inference and is stored through the existing repository.

**Tech Stack:** TypeScript, Zod, Ollama-compatible local model API, local ASR sidecar, Vitest, React Testing Library

## Global Constraints

- Analysis starts only after the user selects one video and clicks `拆解视频`.
- Original videos are never persisted.
- Temporary media exists only in the operating-system temporary directory and is deleted on success, cancellation, failure, and next-startup cleanup.
- Prefer public captions, body text, and hashtags before audio processing.
- If full text cannot be obtained, label the result `基础拆解` and never present invented text as an original script.
- Recognized text and AI inference are displayed in separate sections.
- Search and Excel export must remain usable when local models are unavailable.

---

## File Structure

- `electron/ai/model-runtime.ts`: model availability, health, invocation, and cancellation.
- `electron/ai/transcript-service.ts`: caption-first transcript acquisition.
- `electron/ai/temp-media-lease.ts`: guaranteed temporary media cleanup.
- `electron/ai/asr-sidecar.ts`: typed local ASR process wrapper.
- `src/domain/analysis.ts`: strict analysis schema and completeness labels.
- `src/services/analysis-service.ts`: prompt construction, model call, validation, and persistence.
- `electron/ipc/analysis-ipc.ts`: analysis start, cancel, retry, and status.
- `src/features/analysis/AnalysisPage.tsx`: selected video and structured analysis UI.
- `src/features/analysis/AnalysisSection.tsx`: reusable copyable analysis card.
- `src/features/settings/LocalModelSettings.tsx`: install checks and model selection.

### Task 1: Local model health and settings

**Files:**
- Create: `electron/ai/model-runtime.ts`
- Create: `electron/ipc/analysis-ipc.ts`
- Modify: `electron/preload.ts`
- Create: `src/features/settings/LocalModelSettings.tsx`
- Test: `electron/ai/model-runtime.test.ts`
- Test: `src/features/settings/LocalModelSettings.test.tsx`

**Interfaces:**
- Produces: `ModelStatus = "not-installed" | "stopped" | "ready" | "error"`, `ModelRuntime.status()`, `.listModels()`, `.generate(request, signal)`, and `.cancel(taskId)`.

- [ ] **Step 1: Write failing health and cancellation tests**

Mock the local model endpoint. Verify unavailable service returns `not-installed`, a listed configured model returns `ready`, invalid JSON becomes a typed `ModelResponseError`, and abort cancels the request.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- electron/ai/model-runtime.test.ts`

- [ ] **Step 3: Implement model runtime with loopback-only access**

Accept only `http://127.0.0.1` or `http://localhost` endpoints. Set connect and generation timeouts, redact prompt content from logs, and never start a download without a user confirmation action.

- [ ] **Step 4: Implement settings UI and verify**

Show service state, selected model, estimated model size supplied by the runtime, storage directory, `检查环境`, `安装说明`, and `仅搜索与导出` mode.

Run: `npm test -- electron/ai/model-runtime.test.ts src/features/settings/LocalModelSettings.test.tsx`

- [ ] **Step 5: Commit**

```powershell
git add electron/ai/model-runtime.ts electron/ipc/analysis-ipc.ts electron/preload.ts src/features/settings
git commit -m "feat: add local model runtime checks"
```

### Task 2: Caption-first transcript and temporary media cleanup

**Files:**
- Create: `electron/ai/temp-media-lease.ts`
- Create: `electron/ai/asr-sidecar.ts`
- Create: `electron/ai/transcript-service.ts`
- Test: `electron/ai/temp-media-lease.test.ts`
- Test: `electron/ai/transcript-service.test.ts`

**Interfaces:**
- Produces: `TranscriptResult = { mode: "caption" | "asr" | "metadata-only"; text: string | null; language: string | null; warnings: string[] }`, `TempMediaLease.create(taskId)`, `.path`, `.dispose()`, and `TranscriptService.acquire(video, signal)`.

- [ ] **Step 1: Write failing cleanup tests**

Test that `dispose()` removes the task directory, calling it twice is safe, an aborted ASR task removes files, a thrown ASR error removes files, and startup cleanup removes only expired directories carrying the app-specific lease marker.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- electron/ai/temp-media-lease.test.ts electron/ai/transcript-service.test.ts`

- [ ] **Step 3: Implement the lease and transcript decision order**

The order is: visible platform caption → visible body text suitable as script → locally processed normal-playback audio → metadata-only. Wrap every media operation in `try/finally { await lease.dispose(); }`. Reject paths outside the app-owned temporary root.

- [ ] **Step 4: Verify cleanup under success, failure, and cancellation**

Run: `npm test -- electron/ai/temp-media-lease.test.ts electron/ai/transcript-service.test.ts`

Expected: PASS and the test temporary root is empty.

- [ ] **Step 5: Commit**

```powershell
git add electron/ai/temp-media-lease.ts electron/ai/asr-sidecar.ts electron/ai/transcript-service.ts
git commit -m "feat: acquire transcripts without persisting media"
```

### Task 3: Structured analysis schema and service

**Files:**
- Create: `src/domain/analysis.ts`
- Create: `src/services/analysis-service.ts`
- Modify: `electron/db/migrations/001-initial.sql`
- Modify: `electron/db/video-repository.ts`
- Test: `src/services/analysis-service.test.ts`

**Interfaces:**
- Produces: `VideoAnalysis`, `AnalysisCompleteness = "full" | "basic"`, and `AnalysisService.analyze(videoKey, signal): Promise<VideoAnalysis>`.

- [ ] **Step 1: Define and test the strict schema**

```ts
export const videoAnalysisSchema = z.object({
  completeness: z.enum(["full", "basic"]),
  sourceText: z.object({ mode: z.enum(["caption", "asr", "metadata-only"]), text: z.string().nullable() }),
  summary: z.string().min(1),
  audience: z.array(z.string()),
  contentType: z.string().min(1),
  hook: z.string().nullable(),
  structure: z.array(z.object({ section: z.string(), purpose: z.string(), evidence: z.string().nullable() })),
  emotions: z.array(z.string()),
  painPoints: z.array(z.string()),
  benefits: z.array(z.string()),
  callToAction: z.string().nullable(),
  script: z.string().nullable(),
  viralFactors: z.array(z.string()),
  reusableFormula: z.string().min(1),
  warnings: z.array(z.string()),
});
```

Test rejection of missing completeness, string arrays represented as prose, and `script` output when transcript mode is `metadata-only`.

- [ ] **Step 2: Run the schema/service test and verify failure**

Run: `npm test -- src/services/analysis-service.test.ts`

- [ ] **Step 3: Implement evidence-bounded prompting and validation**

The prompt must explicitly forbid reconstructing an original script without caption/ASR text. For `metadata-only`, force `completeness: "basic"`, `script: null`, and a warning. Retry malformed JSON once with a schema-repair instruction, then return a typed failure.

- [ ] **Step 4: Persist analysis version and model metadata**

Store video key, schema version, completeness, source mode, validated JSON, model identifier, and timestamps. Never store temporary media paths.

- [ ] **Step 5: Run tests and commit**

Run: `npm test -- src/services/analysis-service.test.ts electron/db/video-repository.test.ts`

```powershell
git add src/domain/analysis.ts src/services/analysis-service.ts electron/db
git commit -m "feat: generate evidence-bounded video analyses"
```

### Task 4: Analysis page, cancellation, retry, and history

**Files:**
- Create: `src/features/analysis/AnalysisPage.tsx`
- Create: `src/features/analysis/AnalysisSection.tsx`
- Create: `src/features/analysis/analysis-store.ts`
- Modify: `src/features/search/ResultCard.tsx`
- Modify: `electron/ipc/analysis-ipc.ts`
- Test: `src/features/analysis/AnalysisPage.test.tsx`
- Test: `e2e/analysis-workflow.spec.ts`

**Interfaces:**
- Consumes: `VideoAnalysis` and `window.radar.analysis.start(videoKey)`, `.cancel(taskId)`, `.retry(analysisId)`.
- Produces: copyable structured analysis page and status states `preparing`, `transcribing`, `analyzing`, `complete`, `failed`, `cancelled`.

- [ ] **Step 1: Write failing selection and labeling tests**

Test that no analysis starts without a selected card, the page labels `识别文本` separately from `AI 分析`, a basic analysis shows `未获得完整脚本`, and cancel returns to a retryable state.

- [ ] **Step 2: Run UI tests and verify failure**

Run: `npm test -- src/features/analysis/AnalysisPage.test.tsx`

- [ ] **Step 3: Implement status-driven UI and copy actions**

Render video provenance and links first, then summary, hook, structure, source transcript, viral factors, and reusable formula as separate cards. Copy actions copy only their section. Keep the search result list usable while analysis runs.

- [ ] **Step 4: Add Electron end-to-end cancellation and restart tests**

Use a deterministic fake model stream, cancel midway, assert the temporary root is empty, retry, complete, restart the app, and assert the saved analysis is visible.

- [ ] **Step 5: Verify and commit**

Run: `npm test && npm run typecheck && npm run test:e2e`

```powershell
git add src/features/analysis src/features/search/ResultCard.tsx electron/ipc/analysis-ipc.ts e2e
git commit -m "feat: add local video analysis workflow"
```

## Phase Acceptance

Analyze one caption-backed fixture, one ASR fixture, and one metadata-only fixture. Confirm source/AI separation, cancel behavior, history, model-unavailable fallback, and an empty temporary-media directory after every case. Record results in `docs/verification/local-ai-analysis.md`.
