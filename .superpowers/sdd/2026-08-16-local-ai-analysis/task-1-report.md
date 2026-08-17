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
