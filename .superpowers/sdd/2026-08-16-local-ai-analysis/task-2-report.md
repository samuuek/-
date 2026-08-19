# Task 2 report: Caption-first transcripts and temporary media cleanup

## Outcome

Implemented caption-first transcript acquisition, an app-owned temporary media lease, and a bounded local ASR sidecar. The path order is visible platform caption, suitable visible body text, explicitly opted-in local ASR from normal playback, then `metadata-only`. No original video or audio is persisted outside the operating-system temporary directory.

## RED evidence

- Initial focused run: all three suites failed because `temp-media-lease`, `asr-sidecar`, and `transcript-service` did not exist.
- Ownership regression: replacing one lease marker with another lease's marker allowed deletion before unique marker identities were implemented; two tests failed as expected.
- Absolute cleanup deadline regression: a pending ownership validation escaped the removal-only timeout before the deadline was moved around the complete disposal operation; one test failed as expected.

## Implementation

- Lease task identifiers are canonical UUIDs. Each lease uses an atomic unique direct child under `os.tmpdir()/video-inspiration-radar-media-leases`, an exclusive media file, and an app marker containing a unique ownership nonce.
- Resolved and real paths must remain beneath the real app root. Disposal revalidates the directory type, containment, regular marker file, and exact per-instance nonce before deletion.
- Disposal is idempotent and has one absolute deadline covering validation and removal. Late rejections are consumed. Startup cleanup inspects direct children only, rejects symlinks/junctions, requires a valid app marker, rechecks marker freshness, and retains unknown, replaced, linked, or new entries.
- ASR launches an absolute executable with positional arguments and `shell: false`; stderr is drained and never logged. Timeout, cancellation, spawn/exit failure, output byte limits, JSON parsing, and an allowlisted result schema are enforced.
- Transcript acquisition never touches media for a visible caption or script-suitable visible body. Audio requires both explicit opt-in and normal playback plus injected media/ASR providers. Every acquired lease is disposed in `finally` on success, failure, or cancellation.
- When full text is unavailable, the result is explicitly `metadata-only`, has `text: null`, and carries warnings; it cannot be presented as an original script.

## Verification

- Focused Task 2 gate: 3 files, 26 tests passed.
- TypeScript typecheck: passed.
- Full workspace Vitest: 40 files, 538 tests passed.
- Production build: passed.
- `git diff --check`: passed with a Windows line-ending notice only.

## Scope

- No UI, preload, IPC, database, search connector, trending, or shared Task 1 files were changed.
- The media provider and local ASR executable remain injected integration boundaries for the later analysis workflow.

## Review fix round 1

- Timeout, abort, oversized output, and stream failure now use a required narrow `ProcessTreeTerminator`/Windows Job-helper contract. The sidecar never falls back to `child.kill`, a shell, `taskkill`, or process enumeration. It waits for confirmation that the whole managed tree exited before returning the original error and applies a separate absolute termination deadline.
- Child, stdout, and stderr error events are consumed both while active and after settlement. Stderr content remains discarded and absent from logs. ASR JSON now rejects unknown fields.
- If the process-tree helper cannot confirm exit, transcript acquisition leaves the audio lease for next-start cleanup instead of deleting a file that may still be open.
- Lease directories are UUID-named atomic children. Disposal and startup cleanup first atomically rename the candidate to another UUID path inside the same real app root, then revalidate directory type, realpath containment, exact marker nonce, and age before deletion.
- Cleanup deadlines are stage gates: after expiry, a late validation cannot begin removal. Concurrent calls share one attempt; failed or timed-out attempts can be retried after their late work settles, and all late rejections are consumed.
- Startup cleanup ignores non-UUID direct children, never follows symlinks/junctions, and revalidates raced replacements after claiming them.

### Round 1 TDD and verification evidence

- Initial review RED: 8 expected failures across tree termination, termination waiting, strict JSON, UUID naming, deadline gates, retry, and claim-before-delete behavior.
- Additional RED regressions reproduced a spawn-window abort race and unsafe audio deletion after unconfirmed process-tree exit.
- Focused GREEN: 3 files, 34 tests passed.
- TypeScript typecheck: passed.
- Production build: passed.
- Full workspace verification is intentionally serialized behind the concurrently owned Task 3 run and will be recorded after that work reaches a stable commit.

## Review fix round 2

- Entering `terminating` now synchronously replaces the active child/stdout/stderr error handlers with termination-period sinks before the process-tree helper can yield.
- Errors emitted while abort or timeout termination is pending cannot become unhandled events or expose their contents.
- The three temporary sinks are removed when tree exit is confirmed or the termination deadline settles, so repeated calls do not accumulate listeners.

### Round 2 TDD and verification evidence

- RED: the abort and timeout cases both threw synchronously when the child emitted `error` while the tree terminator was pending.
- Focused GREEN: 3 files, 34 tests passed.
- Full workspace Vitest: 41 files, 558 tests passed.
- TypeScript typecheck: passed.
- Production build: passed.
