# Platform connector verification

## Offline acceptance — 2026-08-17

- Automated connector, parser, browser-policy, recovery, repository, IPC, renderer, build, compiled-database, and mock Electron coverage was run without platform network access.
- Mock Electron acceptance covers completed search, cancellation, persisted-result restart, verification pause, and continuing the same search job.
- Recovery persistence accepts only typed counts/state, fixed diagnostics, and sanitized official URLs; automated checks reject extra sensitive fields and query-bearing recovery URLs.
- This offline acceptance does not verify current live platform DOM, login behavior, or public metrics.

### Local Electron runner caveat

- The mock Electron business workflow passed 2/2 in a clean `DEBUG=pw:api` run (13.6s), including pause and continue.
- Earlier GPU/teardown timeouts left nine elevated orphan Electron test processes on this machine. The default runner can time out while those processes remain; the system rejected precise termination. Restart Windows or manually end only those orphan test processes, then rerun the default `npm run test:e2e` command.

## NEEDS_USER_LOGIN

- Sign in visibly to Douyin, replace the representative fixture with sanitized authenticated DOM, and run one neutral `limit=3` search. Record only the public term, timestamp, result count, and pass/fail.
- Sign in visibly to Xiaohongshu, replace the representative fixture with sanitized authenticated DOM, verify visible follower/engagement fields, and run one neutral `limit=3` search. Record only the public term, timestamp, result count, and pass/fail.
- Run one combined two-platform search, force one logout, complete one manual verification pause/resume, and cancel one running search.
- Inspect application logs after those checks and confirm that no password, SMS code, cookie, header, session token, raw page HTML, private query URL, or raw connector error was recorded.
