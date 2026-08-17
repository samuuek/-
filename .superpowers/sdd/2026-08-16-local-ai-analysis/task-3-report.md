# Task 3 report: Evidence-bounded structured analyses

## Outcome

Implemented a strict `VideoAnalysis` domain schema, an evidence-bounded analysis service, ordered migration 006, and analysis persistence/history APIs. Recognized source text is assembled from the transcript service and remains separate from model-generated fields. The model cannot supply or replace `sourceText`.

## RED evidence

- The initial focused run failed because `src/domain/analysis.ts`, `src/services/analysis-service.ts`, migration 006, and the repository analysis APIs did not exist.
- Migration assertions observed only versions 1–5 before migration 006 was created.
- A repair-prompt regression failed because the second stateless model request did not repeat the strict output shape; the repair request now carries the complete schema again.

## Implementation

- `videoAnalysisSchema` is strict and rejects missing completeness, prose in place of string arrays, extra fields, metadata-only source text, non-basic metadata-only results, metadata-only script claims, and missing disclosure warnings.
- The model receives only allowlisted video/transcript evidence and returns only the strict AI-field shape. Trusted transcript mode/text and warnings are assembled after model validation.
- Metadata-only results are always `basic`, have `sourceText.text: null`, force `script: null`, and include `full-transcript-unavailable` plus `metadata-only-analysis`.
- Malformed or schema-invalid model JSON receives exactly one strict schema-repair request. A second failure becomes `AnalysisGenerationError`; neither invalid response is persisted.
- Abort checks surround lookup/transcript/model/repair/persistence boundaries and normalize to `AbortError` before later work can begin.
- Migration 006 extends the existing analyses table without rewriting historical migration 001. New rows store stable analysis/video identifiers, schema version, completeness, source mode, validated JSON, actual model identifier, and timestamps.
- Repository input is runtime-strict and rejects extra fields such as prompts or temporary paths. Exact platform video keys prevent cross-platform or canonical-alias mismatches. History and latest analysis survive database restart; legacy rows without validated JSON remain excluded.

## Verification

- Focused analysis/repository/migration/runtime gate: 4 files, 31 tests passed.
- TypeScript typecheck: passed.
- Full workspace Vitest: 41 files, 558 tests passed in the final serialized run.
- Production build: passed after the concurrent Task 2 type surface returned to green.
- Compiled database runtime copied and loaded migrations 001–006.
- `git diff --check`: passed with Windows line-ending notices only.

## Scope

- No UI or analysis workflow IPC from Task 4 was implemented.
- No Task 2 transcript, temporary-media, or ASR files were modified by this task.
- No prompt, temporary media path, or raw invalid model response is stored.

## Review fix round 1

- Analysis no longer fabricates a transcript source from stored metadata. A trusted `TranscriptSourceResolver` must bind visible caption/body/playback evidence and the explicitly opted-in `TranscriptService` media context to the selected video. Caption and ASR both run through the real transcript service; without a resolver the result fails closed to metadata-only.
- Local audio remains double-gated by the resolver's explicit opt-in and the resolver-bound transcript service. An unrelated page/media provider is never used, and this task adds no private media grab or download path.
- Analysis history is resolved through the immutable `videos.id` foreign key rather than mutable `video_key` text. Both the original canonical-URL key and a later platform-ID key reach the same history after identity upgrade and restart, while platform scoping and ambiguous URL aliases fail closed. Migration 007 was unnecessary because migration 006 already persisted the required video-row foreign key.
- Equal `created_at` timestamps are ordered by SQLite's monotonic insertion `rowid`, not random UUID lexical order, so latest/history remain deterministic after restart.

### Round 1 TDD and verification evidence

- Initial RED: 8 failures reproduced ignored trusted evidence, unsafe stored-body fallback, missing URL aliases/history, and UUID-based tie ordering.
- A resolver-context regression then failed when an unrelated global transcript provider was used instead of the selected page's provider.
- Focused GREEN: 4 files, 37 tests passed; the two primary suites contain 34 tests.
- Phase acceptance coverage includes trusted caption, opted-in local ASR, resolver-less metadata-only fallback, and abort immediately after resolver settlement.
- Full workspace Vitest: 41 files, 564 tests passed with a 30-second per-test ceiling. The default 15-second nested-build runtime test exceeded its timeout only under the parallel full-suite load; its dedicated compiled-runtime run passed 1/1 in 4.15 seconds.
- TypeScript typecheck: passed.
- Production build: passed.
- Compiled database runtime: passed and loaded migrations 001–006.
