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
