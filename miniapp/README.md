# Video Inspiration Radar mini program

The cloud function is fixture-only. It has no official-platform, live-network, or scraping search mode.

## Deploy the API cloud function

1. Set `WECHAT_USER_PEPPER` and `SEARCH_KEYWORD_PEPPER` in the cloud-function environment. Both are required; a missing value rejects requests.
2. From `miniapp`, run `npm run build`; it creates deployable CommonJS `cloudfunctions/api/index.js` with all shared and service code bundled. Deploy this artifact as the default `index.main` handler.
3. In `miniapp/cloudfunctions/api`, install the lockfile dependencies for the external `wx-server-sdk` runtime dependency, then deploy the generated bundle.
4. Set the real AppID and CloudBase environment in WeChat Developer Tools. Those environment-specific values remain a deployer's action and are intentionally not committed.

## CloudBase collections and indexes

Create these collections. All user values below are SHA-256/HMAC hashes; never store platform caller identities.

| Collection | Document key / index | Retention |
| --- | --- | --- |
| `allowed_users` | document ID = `userId`; `userId` unique | retained until approval is removed |
| `access_requests` | document ID = `userId`; unique | retained for review; records are pending-only |
| `favorites` | document ID = SHA-256(`userId|platform|contentId`); unique; index `userId` | retained until the user clears favorites |
| `search_events` | index `userId`; BSON Date `createdAt`; TTL index `expireAfterSeconds: 2592000` | 30 days |
| `search_rate_states` | document ID = `userId`; unique | retained for rate-limit enforcement; privacy clearing does **not** remove it |
| `service_config` | document ID = `runtime`; exact fixture-only runtime config | retained until explicitly changed |
| `security_logs` | BSON Date `createdAt`; TTL index `expireAfterSeconds: 2592000` | 30 days |

Runtime document-key queries are correct without the optional query indexes, but configure the listed indexes before production traffic.

Seed `service_config/runtime` exactly as `{"dataMode":"fixture","apiVersion":"v1","searchEnabled":true}`. A missing or malformed configuration fails every valid operation closed; setting `searchEnabled` to `false` disables searches while account status remains fixture-only.
