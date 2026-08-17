# Task 1 report: Local model health and settings

## Outcome

Implemented a loopback-only Ollama-compatible model runtime, strict single-task analysis IPC, a typed preload bridge, and a fail-closed local-model settings card. The application only checks the configured local service; it never downloads a model, launches an installer, or starts a model process.

## RED evidence

- Initial focused run failed all three suites because `model-runtime`, `analysis-ipc`, and `LocalModelSettings` did not exist.
- The preload bridge test failed with an absent `analysis` API before the bridge was restored.
- Security regressions failed before their fixes for redirect escape, extra payloads on payload-free IPC, port zero/leading-zero ambiguity, caller-provided abort reasons, stale settings checks, and App settings composition.

## Implementation

- Only exact `http://127.0.0.1:<port>` and `http://localhost:<port>` endpoints are accepted. Userinfo, HTTPS, external hosts, IPv6, alternative IPv4 encodings, missing/zero/non-canonical ports, paths, query strings, and fragments are rejected. Redirects are disabled.
- Health differentiates `not-installed`, `stopped`, `ready`, and `error`; model metadata includes runtime-supplied byte size and modification time.
- Connection and generation operations have independent absolute timeouts. Generation supports both caller abort and task-id cancellation, normalized to typed abort errors.
- Invalid JSON and invalid response shapes become `ModelResponseError`. Logs contain only task/model metadata when a logger is explicitly supplied, never prompts or responses; the default logger is silent.
- Analysis IPC checks the trusted main-frame sender before parsing, strictly validates every payload, and permits only one active generation.
- Settings show status, configured model, estimated size, storage directory, environment check, installation guidance, and the always-available search/export-only path. Missing IPC and stale async checks fail closed.

## Verification

- Focused Task 1 gate: 5 files, 33 tests passed.
- TypeScript typecheck: passed.
- Full workspace Vitest: 36 files, 499 tests passed.
- Production build: passed.
- Compiled database runtime: 1 file, 1 test passed.
- Electron E2E: both search workflows passed. The trending workflow exposed an independently owned fixture defect (the seven-day mock set can produce only nine unique topics while asserting Top 10); root cause was recorded and handed to the trending task owner before this isolated Task 1 commit.
- `git diff --check`: passed with Windows line-ending notices only.

## Scope

- No ASR, transcript acquisition, temporary media, analysis schema/service, or analysis workflow was added.
- No software or model was downloaded or started.

## Review fix round 1

- `/api/tags` now accepts official Ollama model objects with additional fields while requiring valid `name`, `size`, and `modified_at`. Only the three allowlisted renderer fields are mapped out; digest, details, and arbitrary fields cannot cross the runtime boundary.
- Model health and model-list requests update independently. A failed tag listing no longer erases `not-installed`, `stopped`, or `error`, and any bridge-backed environment check remains retryable. A missing bridge still disables the action.
- Generation and cancellation IPC require exactly one argument and reject missing or extra positional values after checking the trusted sender.
- Analysis IPC now owns an idempotent lifecycle. Shutdown blocks new work, aborts the active generation, and drains its exact settlement promise without letting an older terminal clear newer state.
- Windows last-window handling waits for analysis work consistently with search and trending. Before-quit shutdown drains analysis before browser sessions and the database, while preserving cleanup if the analysis drain fails.

### Round 1 TDD evidence

- Initial focused RED: 4 files, 12 expected failures / 26 passes.
- Focused GREEN: 4 files, 38 tests passed.
- TypeScript typecheck: passed.
- Full workspace Vitest: 37 files, 510 tests passed.
- Production build: passed.
- Compiled database runtime: 1 file, 1 test passed.
- Electron E2E: 3 workflows passed in 18.7 seconds.

## Review fix round 2

- Windows last-window handling now starts the idempotent analysis shutdown immediately, then coordinates search, trending, and exact analysis settlement before quitting. An active local generation is aborted instead of waiting for its 120-second timeout.
- Before-quit also starts analysis shutdown before awaiting search or trending. A synchronous reentry guard prevents duplicate cleanup/database close/final quit while the analysis abort is being initiated.
- Analysis cleanup rejection is consumed immediately and cannot create an unhandled rejection while other resources drain; session and database cleanup still continue.
- The public renderer contract now includes `{ status: "shutting-down" }` and the preload contract test proves this value crosses unchanged.

### Round 2 TDD evidence

- Initial focused RED: main-runtime had three expected behavioral failures; typecheck rejected both the new window-close shutdown option and the missing renderer `shutting-down` union.
- A dedicated reentry regression then failed with two analysis shutdown calls before the guard was added.
- Focused lifecycle/contract GREEN: 3 files, 15 tests passed.
- TypeScript typecheck: passed.
- Full workspace Vitest: 37 files, 512 tests passed.
- Production build: passed.
- Compiled database runtime: 1 file, 1 test passed.
- Electron E2E with Playwright browser diagnostics enabled: 3 workflows passed in 16.2 seconds and every launched process reported exit code 0. Two prior runs without diagnostics passed all three scenarios but hit the known worker-teardown timeout after completion; no application assertion failed.
