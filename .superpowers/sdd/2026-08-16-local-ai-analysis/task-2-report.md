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
