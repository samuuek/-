# Trending discovery verification

## Offline status

- Deterministic ranking, snapshot persistence, orchestration, and both visible-page discovery adapters have automated offline coverage.
- Platform adapter fixtures are synthetic representative sanitized HTML. They are intentionally labelled synthetic and are not evidence of a live platform capture.

## NEEDS_USER_LOGIN

- [ ] Capture sanitized authenticated Douyin visible hot-page fixture and calibrate selectors.
- [ ] Capture sanitized authenticated Xiaohongshu visible discovery-page fixture and calibrate selectors.
- [ ] Run Douyin authenticated `limit=3` smoke and record visible metric availability.
- [ ] Run Xiaohongshu authenticated `limit=3` smoke and record visible metric availability.
- [ ] Confirm verification and login-expired pauses retain the visible page for manual action without further automation.

Do not mark these checks passed from synthetic fixtures or offline mocks.
