# Video Inspiration Radar mini program

This is an internal WeChat experience build. It runs independently of the Windows desktop application and uses only the WeChat Cloud Development API function named `api`. The first release is permanently fixture-only: it does not contain browser automation, scraping, QR login, platform credentials, downloads, exports, or real Douyin search.

## Automated checks

From the repository root:

```powershell
npm run test:miniapp
npm run verify:miniapp
```

`test:miniapp` runs the mini-program tests and the release-verifier tests. `verify:miniapp` recreates the deterministic pre-upload staging area at `miniapp/dist/` and scans every staged upload file. It fails closed for secrets, raw identity use outside the one CloudBase identity boundary, browser automation/scraping dependencies, non-HTTPS links, source maps, `.env` files, client-side database access, client owner identifiers, invented client environment identifiers, unapproved live-mode switches, source TypeScript, local `node_modules`, test/fixture files, utility-only JavaScript bundles, multiple framework registrations, and a client package larger than 1,800,000 bytes.

## CloudBase setup — NEEDS_USER_ACTION

The mini-program owner must complete the following in the official WeChat Developer Tools and Cloud Development console. Do not put an AppID, environment ID, pepper, access token, or platform secret in this repository or in chat.

1. In WeChat Developer Tools, import `miniapp/project.config.json`, select the owner's real AppID through private local project settings, and create or select one Cloud Development environment. In the official Cloud Development console, set that target environment as this AppID's **default environment**. The client deliberately calls `wx.cloud.init({ traceUser: true })` without an `env` field and therefore uses only the official AppID default; do not add an environment ID to source. The committed project keeps only `touristappid`; its public roots point only to `dist/miniprogram/` and `dist/cloudfunctions/`.
2. From `miniapp`, run `npm run build` (or run `npm run verify:miniapp` at repository root). This recreates the pre-upload staging area: `miniapp/dist/miniprogram/` contains bundled JavaScript plus the required WXML/WXSS/JSON, while `miniapp/dist/cloudfunctions/api/` contains only `index.js`, `package.json`, and `package-lock.json`.
3. Deploy `miniapp/dist/cloudfunctions/api/` as the single cloud function named `api`, using the default `index.main` entry point. CloudBase installs the production dependency declared in the staged package manifest; do not upload local `node_modules`, test files, source TypeScript, or source maps.
4. In the CloudBase server-side secret configuration, set `WECHAT_USER_PEPPER` and `SEARCH_KEYWORD_PEPPER`. These are server-only values. The API fails closed when either is absent; never copy their values to the client, database records, source files, screenshots, or logs.
5. Create the collections and indexes below before testing. Cloud database permissions must not grant the client direct collection reads or writes; only the `api` cloud function accesses these collections.

### Collections, indexes, and retention

All `userId` values below are irreversible HMAC/SHA-256-derived identifiers. Do not store raw WeChat OpenIDs.

| Collection | Required document key / index | Retention and purpose |
| --- | --- | --- |
| `allowed_users` | document ID = `userId`; unique | remains until the administrator removes approval |
| `access_requests` | document ID = `userId`; unique | pending-only request records for administrator review |
| `favorites` | document ID = SHA-256(`userId|platform|contentId`); unique; compound index `userId` ascending, `savedAt` descending, `id` ascending | remains until the user clears favorites; supports stable owner-scoped database pagination |
| `search_events` | index `userId`; TTL index on BSON Date `createdAt`, `expireAfterSeconds: 2592000` | 30 days |
| `search_rate_states` | document ID = `userId`; unique; TTL index on BSON Date `updatedAt`, `expireAfterSeconds: 3600` | rolling one-hour rate limit; every start/finish refreshes `updatedAt`; privacy clearing must not delete or reset it |
| `service_config` | document ID = `runtime` | fixture-only server configuration |
| `security_logs` | TTL index on BSON Date `createdAt`, `expireAfterSeconds: 2592000` | 30 days |

Before uploading, seed `service_config/runtime` exactly as:

```json
{"dataMode":"fixture","apiVersion":"v1","searchEnabled":true}
```

The API re-reads and validates this document for every request. A missing or malformed document fails closed. Set `searchEnabled` to `false` to temporarily stop searches while retaining fixture-only account status.

### Allowlist and access requests — NEEDS_USER_ACTION

1. Add the administrator's approved hashed user record to `allowed_users` only through the official CloudBase console or a separately reviewed administrator process.
2. A non-allowlisted person opens the experience build once to create a pending access request and sees only its short request code.
3. The administrator checks that code in the official CloudBase console, verifies the intended person out of band, then adds the matching hashed identity to `allowed_users`.
4. Never change an `access_requests` record to `approved`; it is not an authorization source. Removing a record from `allowed_users` revokes access on the next API request.

## Rollback

To roll back safely, retain the fixture configuration above, set `searchEnabled` to `false` if traffic must pause, deploy the last verified `api` bundle, and use the official console to remove any unintended allowlist record. Do not introduce a webpage, scraper, desktop relay, or automatic fallback. The release verifier will reject a committed active `douyin-official` mode unless a future reviewed change records official approval.

## Experience build and phone acceptance — NEEDS_USER_ACTION

The following cannot be performed from this repository because they require the mini-program account owner and an actual WeChat test account:

1. Before upload, confirm in the official console that the intended Cloud Development environment is the selected AppID's default environment. Use Developer Tools preview on a real phone and verify an account-status request reaches that environment; do not upload if it reaches another environment or fails closed.
2. In WeChat Developer Tools, upload an experience build and add the tester as an experience member in the official console.
3. On a phone, open the experience build after the development computer and desktop application are closed. Verify: allowlisted access, fixture search, favorite, relaunch, and favorite restoration on another phone for the same WeChat user.
4. Verify a non-allowlisted test account cannot search or read favorites.
5. Record the result in `docs/verification/wechat-mini-program.md`; do not mark these checks complete until they are observed on the phone.

## Douyin official search — NEEDS_DOUYIN_APPROVAL

Real Douyin search is not shipped. The owner must separately register the official application, submit the real use case, receive the `video.search` permission, and complete a new reviewed adapter/configuration change. Until then every result is labelled as test data and does not expose an official-content link.
