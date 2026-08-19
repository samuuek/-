# Local AI analysis verification

## Offline automated verification — 2026-08-17

- Focused lifecycle, transcript-source, analysis-service, and analysis-IPC coverage passed: 4 files / 53 tests.
- The resolver tests cover aborting or timing out a pending session lookup and page creation, closing a page that arrives after abandonment, and bounding both ordinary page close and source-owned page disposal.
- Evidence tests accept only the currently allowlisted platform-specific caption/body selectors. Generic `article`, `.desc`, and `.content` elements are deliberately treated as untrusted UI, so comments and recommendations cannot become full transcript evidence.
- Persistence/IPC coverage verifies that a completed task reports the exact record returned by its own save, even when an older analysis has a future `createdAt` value. Completion does not infer identity from wall-clock ordering.
- Full serialized Vitest verification passed: 49 files / 624 tests.
- TypeScript typecheck and the production build passed.
- Compiled application/database/local-ASR runtime verification passed: 3 files / 9 tests.
- Deterministic Electron acceptance passed: 4/4 workflows, including analysis cancellation, retry, caption/ASR/metadata fixtures, and history restoration.

These results use deterministic fixtures and process doubles. They do not prove that a locally installed model, a real ASR executable/model, or either live platform currently works in the user's environment.

## NEEDS_USER_ENV

- [ ] Configure the intended real local model runtime and installed model, then run caption-backed and metadata-only analyses. Verify cancellation, restart/history restoration, and sanitized logs.
- [ ] Configure the real ASR executable and model, explicitly opt in to local audio for a captionless public video, and verify recognized text, task cancellation, bounded shutdown, and removal of application-owned temporary media.
- [ ] Sign in visibly to Douyin and Xiaohongshu, open one exact public detail page on each platform, and calibrate the platform-specific visible caption/body selectors. Confirm that comments, recommendations, and surrounding UI remain excluded.
- [ ] Inspect logs after the real-environment checks and confirm that no cookie, header, token, private URL query, raw page HTML, raw model output, or temporary-media content was retained.

Do not mark these checks passed from offline fixtures, mock Electron workflows, or synthetic ASR output.
