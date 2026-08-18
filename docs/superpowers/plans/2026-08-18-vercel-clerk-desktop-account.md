# Vercel + Clerk Desktop Account Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a secure first-party video-inspiration-radar account to the Electron app using Clerk OAuth public-client PKCE and a Vercel-hosted `/api/v1/me`, while keeping Douyin and Xiaohongshu sessions and business data local.

**Architecture:** A standalone Next.js application under `cloud/` runs on Vercel and validates Clerk OAuth tokens. The Electron main process owns PKCE, callback handling, tokens, refresh, and cloud networking; the renderer sees only a strict sanitized account snapshot through trusted IPC. Platform sessions remain in the existing `SessionManager` and never cross the cloud boundary.

**Tech Stack:** Electron 43, TypeScript, React 19, Zod 4, Next.js 16, `@clerk/nextjs` 7, OAuth 2.0 Authorization Code + PKCE, Vercel Functions, Vitest 4, Playwright.

**Spec:** `docs/superpowers/specs/2026-08-18-vercel-clerk-desktop-account-design.md`

## Global Constraints

- The desktop OAuth client is public: no client secret may appear in source, renderer state, logs, packaged resources, or environment variables read at runtime.
- OAuth scopes are exactly `openid profile email`; the redirect URI is exactly `video-inspiration-radar://oauth/callback`.
- Cloud account schema version is exactly `1`; unknown response fields fail closed.
- Authorization transactions expire after 5 minutes and are single-use; network requests time out after 10 seconds and accept at most 64 KiB response bodies.
- Access tokens stay in main-process memory. Refresh tokens and cached sanitized profiles persist only through Electron `safeStorage`; if encryption is unavailable, they stay in memory for the current run only.
- Uploading platform cookies, authorization headers, verification data, browser profiles, search data, trending data, analyses, transcripts, prompts, Excel workbooks, SQLite databases, local paths, or model/ASR data is prohibited.
- Cloud failure never disables local search, trending, analysis, export, or platform-account functions.
- Production accepts one fixed Clerk issuer, one fixed Vercel HTTPS API origin, and standard port 443 only. Redirects, URL credentials, raw IP authorities, query-bearing base URLs, and runtime endpoint overrides are rejected.
- Logs contain only registered event names, registered error codes, numeric counts/durations, and HTTP status. They never contain user IDs, emails, tokens, callback URLs, query strings, or bodies.
- The formal package must not contain or enable cloud-account mocks, test keys, test routes, source maps, fixtures, or debug endpoint overrides.
- Node.js 20.9.0 or newer is required for the cloud package; commit the cloud lockfile.

---

## File and Responsibility Map

### Cloud resource service

- `cloud/package.json`, `cloud/package-lock.json`: isolated Next.js/Vitest package and locked dependencies.
- `cloud/next.config.ts`, `cloud/tsconfig.json`, `cloud/vitest.config.ts`: reproducible build and test configuration.
- `cloud/proxy.ts`: Clerk middleware for `/api/*` without adding browser session behavior to the desktop OAuth API.
- `cloud/src/account-contract.ts`: strict v1 response schema, plan/capability enums, email masking.
- `cloud/src/me-handler.ts`: dependency-injected OAuth authorization and sanitized profile mapping.
- `cloud/src/logout-handler.ts`: dependency-injected authenticated refresh-token revocation without logging bodies.
- `cloud/app/api/v1/health/route.ts`: fixed public health response.
- `cloud/app/api/v1/me/route.ts`: Clerk OAuth-token-only resource endpoint.
- `cloud/app/api/v1/logout/route.ts`: Clerk OAuth-token-only revocation endpoint.
- `cloud/app/privacy/page.tsx`, `cloud/app/layout.tsx`: minimal privacy page and document shell.
- `cloud/**/*.test.ts`: route and contract tests with no real credentials.

### Electron security and state

- `electron/cloud/cloud-account-contract.ts`: renderer-safe snapshot and strict API/token schemas.
- `electron/cloud/oauth-pkce.ts`: transaction generation, authorization URL construction, callback parsing.
- `electron/cloud/cloud-http-client.ts`: bounded token exchange/refresh/revoke and `/me` client.
- `electron/cloud/cloud-token-store.ts`: encrypted, atomic, allowlisted refresh-token/profile persistence.
- `electron/cloud/cloud-account-service.ts`: login/refresh/offline/logout state machine and bounded shutdown.
- `electron/cloud/oauth-callback-router.ts`: exact command-line/custom-protocol callback extraction.
- `electron/cloud/cloud-account-production-config.ts`: validates the committed public production configuration asset.
- `electron/cloud/*.test.ts`: deterministic security, lifecycle, and concurrency tests.

### Electron bridge and UI

- `electron/ipc/cloud-account-ipc.ts`: trusted strict cloud-account IPC and progress delivery.
- `electron/preload.ts`, `electron/preload.test.ts`: minimal renderer bridge.
- `src/types/radar-api.d.ts`: renderer-safe cloud-account public API and types.
- `src/features/settings/SoftwareAccount.tsx`, `SoftwareAccount.test.tsx`: software-account card and state transitions.
- `src/app/App.tsx`, `src/app/App.test.tsx`, `src/styles/app.css`: settings integration and presentation.
- `electron/main-production.ts`, `electron/main.ts`, `electron/main-runtime.ts`, matching tests: single-instance callback routing, service wiring, E2E-only mock isolation, shutdown ordering.

### Packaging, E2E, and operations

- `electron/cloud/cloud-account-production.json`: committed public issuer/endpoints/client ID/API origin after provisioning.
- `scripts/copy-electron-assets.mjs`, package-policy and verifier tests: copy and validate the production asset; reject secrets/mocks.
- `e2e/cloud-account.spec.ts`, `e2e/packaged-release-basic.spec.ts`: source/E2E-only behavior and formal-package negative checks.
- `docs/verification/cloud-account.md`, `docs/privacy.md`, `docs/troubleshooting.md`: live setup, privacy, recovery, and manual acceptance.

---

### Task 1: Build the strict Vercel account resource service

**Files:**
- Create: `cloud/package.json`
- Create: `cloud/package-lock.json`
- Create: `cloud/next.config.ts`
- Create: `cloud/tsconfig.json`
- Create: `cloud/vitest.config.ts`
- Create: `cloud/proxy.ts`
- Create: `cloud/src/account-contract.ts`
- Create: `cloud/src/account-contract.test.ts`
- Create: `cloud/src/me-handler.ts`
- Create: `cloud/src/me-handler.test.ts`
- Create: `cloud/src/logout-handler.ts`
- Create: `cloud/src/logout-handler.test.ts`
- Create: `cloud/app/layout.tsx`
- Create: `cloud/app/privacy/page.tsx`
- Create: `cloud/app/api/v1/health/route.ts`
- Create: `cloud/app/api/v1/health/route.test.ts`
- Create: `cloud/app/api/v1/me/route.ts`
- Create: `cloud/app/api/v1/me/route.test.ts`
- Create: `cloud/app/api/v1/logout/route.ts`
- Create: `cloud/app/api/v1/logout/route.test.ts`
- Create: `cloud/.env.example`

**Interfaces:**
- Consumes: Clerk `auth({ acceptsToken: "oauth_token" })`, `clerkClient().users.getUser(userId)`, scopes `profile` and `email`.
- Produces: `AccountResponseV1`, `createMeHandler(dependencies)`, `createLogoutHandler(dependencies)`, `GET /api/v1/health`, authenticated `GET /api/v1/me`, and authenticated `POST /api/v1/logout`.

- [ ] **Step 1: Create the isolated cloud package and failing contract tests**

Use Node `>=20.9.0`, Next `^16`, React `^19`, `@clerk/nextjs` `^7`, Zod `^4`, and Vitest `^4`. The first test must hand-derive the complete response:

```ts
expect(buildAccountResponse({
  id: "user_123",
  firstName: "小明",
  lastName: "王",
  username: null,
  primaryEmail: "xiaoming@example.com",
  privateMetadata: { plan: "free" },
}, new Date("2026-08-18T00:00:00.000Z"))).toEqual({
  schemaVersion: 1,
  account: {
    id: "user_123",
    displayName: "王 小明",
    maskedEmail: "x******g@example.com",
    plan: "free",
    capabilities: ["cloudAccountV1"],
    updatedAt: "2026-08-18T00:00:00.000Z",
  },
});
```

Add cases for one-character local parts, missing display names falling back to `用户`, unregistered plan metadata falling back to `free`, and an output object with any extra field being rejected by `accountResponseV1Schema.strict()`.

- [ ] **Step 2: Run the contract test and verify RED**

Run: `npm --prefix cloud test -- src/account-contract.test.ts`

Expected: FAIL because `account-contract.ts` and `buildAccountResponse` do not exist.

- [ ] **Step 3: Implement the strict account contract**

Export these exact types and values:

```ts
export const accountPlanSchema = z.enum(["free"]);
export const accountCapabilitySchema = z.enum(["cloudAccountV1"]);
export const accountResponseV1Schema = z.object({
  schemaVersion: z.literal(1),
  account: z.object({
    id: z.string().regex(/^user_[A-Za-z0-9]+$/),
    displayName: z.string().trim().min(1).max(80),
    maskedEmail: z.string()
      .regex(/^[A-Za-z0-9*._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/)
      .max(254),
    plan: accountPlanSchema,
    capabilities: z.tuple([z.literal("cloudAccountV1")]),
    updatedAt: z.string().datetime(),
  }).strict(),
}).strict();
```

`buildAccountResponse` must select only the fields above and never spread the Clerk user object.

- [ ] **Step 4: Add failing handler tests for OAuth-only authorization**

Test `createMeHandler({ authenticate, getUser, now })` with complete dependency return values. Assert:

```ts
await expectResponse(handler(new Request("https://cloud.test/api/v1/me")), 401, {
  error: "unauthorized",
});
```

Cover missing/invalid token, wrong token type, missing `profile`, missing `email`, authenticated user, Clerk lookup failure returning `{ error: "account-unavailable" }` with 503, and no response containing raw email, metadata, phone numbers, or Clerk internals.

- [ ] **Step 5: Run handler tests and verify RED**

Run: `npm --prefix cloud test -- src/me-handler.test.ts`

Expected: FAIL because `createMeHandler` does not exist.

- [ ] **Step 6: Implement the handler and route wiring**

The handler interface is:

```ts
export interface OAuthIdentity {
  isAuthenticated: boolean;
  tokenType: "oauth_token" | null;
  userId: string | null;
  scopes: string[];
}

export function createMeHandler(deps: {
  authenticate(): Promise<OAuthIdentity>;
  getUser(userId: string): Promise<ClerkUserProjection>;
  now(): Date;
}): () => Promise<Response>;
```

The route must call `await auth({ acceptsToken: "oauth_token" })`, require both scopes, use `await clerkClient()`, and pass a projection rather than a full user into the mapper. Add `Cache-Control: no-store`, `Content-Type: application/json`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.

- [ ] **Step 7: Add and implement health/privacy behavior**

Health response is exactly:

```json
{"status":"ok","schemaVersion":1}
```

The privacy page states that platform credentials and business data remain local. `.env.example` contains names only:

```env
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
CLERK_SECRET_KEY=
CLERK_OAUTH_APPLICATION_ID=
```

Add `createLogoutHandler({ authenticate, revokeToken })`. It accepts only an authenticated OAuth token with a strict JSON body `{ "refreshToken": "..." }`, caps the request at 8 KiB, calls `clerkClient.oauthApplications.revokeToken({ oauthApplicationId, token })`, returns 204 on success, and returns fixed 400/401/503 responses without echoing the token. Tests must prove the handler never passes a token into its logger/error output and rejects extra body fields.

- [ ] **Step 8: Run cloud gates**

Run:

```bash
npm --prefix cloud test
npm --prefix cloud run typecheck
npm --prefix cloud run build
```

Expected: all commands exit 0; no test uses a real key.

- [ ] **Step 9: Commit Task 1**

```bash
git add cloud
git commit -m "feat: add vercel account resource service"
```

---

### Task 2: Implement PKCE and the bounded cloud HTTP client

**Files:**
- Create: `electron/cloud/cloud-account-contract.ts`
- Create: `electron/cloud/cloud-account-contract.test.ts`
- Create: `electron/cloud/oauth-pkce.ts`
- Create: `electron/cloud/oauth-pkce.test.ts`
- Create: `electron/cloud/cloud-http-client.ts`
- Create: `electron/cloud/cloud-http-client.test.ts`

**Interfaces:**
- Consumes: fixed `CloudAccountPublicConfig` values and injected `fetch`, random bytes, clock, and AbortSignal.
- Produces: `createOAuthTransaction`, `buildAuthorizationUrl`, `parseOAuthCallback`, and `CloudHttpClient` methods used by Task 3.

- [ ] **Step 1: Write failing strict-contract and PKCE tests**

Define desired public types in the tests:

```ts
type CloudAccountStatus =
  | "signed-out" | "authorizing" | "authenticated"
  | "offline-cached" | "expired" | "unavailable";

interface CloudAccountProfile {
  id: string;
  displayName: string;
  maskedEmail: string;
  plan: "free";
  capabilities: ["cloudAccountV1"];
  updatedAt: string;
}
```

Use fixed random bytes to assert a literal RFC 7636 S256 challenge, a 5-minute transaction expiry, exact authorization parameters, and exact scopes. Callback tests must reject wrong protocol/host/path, credentials, missing or duplicate `code`/`state`, fragments, state mismatch, expired transactions, and second consumption.

- [ ] **Step 2: Run PKCE tests and verify RED**

Run: `npm test -- electron/cloud/cloud-account-contract.test.ts electron/cloud/oauth-pkce.test.ts`

Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement strict types and PKCE**

Export:

```ts
export interface OAuthTransaction {
  id: string;
  verifier: string;
  challenge: string;
  state: string;
  nonce: string;
  createdAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
}

export function createOAuthTransaction(options: {
  randomBytes(size: number): Buffer;
  nowMs(): number;
}): OAuthTransaction;

export function parseOAuthCallback(
  rawUrl: string,
  transaction: OAuthTransaction,
  nowMs: number,
): { code: string };
```

Use `timingSafeEqual` for state comparison and mark a transaction consumed before any asynchronous token exchange begins.

- [ ] **Step 4: Write failing HTTP client tests**

Test exact POST form bodies for authorization-code exchange, refresh, and revocation, plus GET `/api/v1/me`. Cover HTTP/non-443/credentials/query base URLs, redirects, abort, 10-second timeout, content type other than JSON, body above 65,536 bytes, unknown JSON fields, token response without `refresh_token`, and 401/403/429/5xx mappings.

- [ ] **Step 5: Run HTTP client tests and verify RED**

Run: `npm test -- electron/cloud/cloud-http-client.test.ts`

Expected: FAIL because `CloudHttpClient` does not exist.

- [ ] **Step 6: Implement the bounded client**

Use this interface:

```ts
export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  tokenType: "Bearer";
}

export class CloudHttpClient {
  exchangeCode(input: { code: string; verifier: string; signal: AbortSignal }): Promise<OAuthTokens>;
  refresh(input: { refreshToken: string; signal: AbortSignal }): Promise<OAuthTokens>;
  revoke(input: { accessToken: string; refreshToken: string; signal: AbortSignal }): Promise<void>;
  getProfile(input: { accessToken: string; signal: AbortSignal }): Promise<CloudAccountProfile>;
}
```

Every fetch uses `redirect: "error"`, an independently cleared timeout, late rejection consumption, bounded streaming reads, and strict Zod parsing. `revoke` calls Vercel `POST /api/v1/logout`; it never calls a Clerk Backend API directly. Never include token values in thrown messages.

- [ ] **Step 7: Run focused and adjacent gates**

Run:

```bash
npm test -- electron/cloud/cloud-account-contract.test.ts electron/cloud/oauth-pkce.test.ts electron/cloud/cloud-http-client.test.ts
npm run typecheck
```

Expected: focused tests and typecheck pass.

- [ ] **Step 8: Commit Task 2**

```bash
git add electron/cloud/cloud-account-contract.ts electron/cloud/cloud-account-contract.test.ts electron/cloud/oauth-pkce.ts electron/cloud/oauth-pkce.test.ts electron/cloud/cloud-http-client.ts electron/cloud/cloud-http-client.test.ts
git commit -m "feat: add secure cloud account oauth client"
```

---

### Task 3: Add encrypted token persistence and the account state machine

**Files:**
- Create: `electron/cloud/cloud-token-store.ts`
- Create: `electron/cloud/cloud-token-store.test.ts`
- Create: `electron/cloud/cloud-account-service.ts`
- Create: `electron/cloud/cloud-account-service.test.ts`

**Interfaces:**
- Consumes: `CloudHttpClient`, PKCE functions, `safeStorage`, atomic filesystem functions, fixed config, system-browser opener, and clock.
- Produces: `CloudTokenStore` and `CloudAccountService` for IPC/runtime wiring.

- [ ] **Step 1: Write failing token-store tests**

Test a record with this exact allowlist:

```ts
interface PersistedCloudAccountV1 {
  schemaVersion: 1;
  refreshToken: string;
  profile: CloudAccountProfile;
}
```

Cover encrypted round trip, atomic sibling partial then rename, concurrent saves serialized, extra fields rejected, decrypt/parse failure causing physical deletion, `safeStorage` unavailable causing no file, clear removing final and partial files, and no token value appearing in errors.

- [ ] **Step 2: Run store tests and verify RED**

Run: `npm test -- electron/cloud/cloud-token-store.test.ts`

Expected: FAIL because `CloudTokenStore` does not exist.

- [ ] **Step 3: Implement `CloudTokenStore`**

Use:

```ts
export class CloudTokenStore {
  availability(): "encrypted" | "memory-only";
  load(): Promise<PersistedCloudAccountV1 | null>;
  save(record: PersistedCloudAccountV1): Promise<"saved" | "memory-only">;
  clear(): Promise<void>;
}
```

Write only encrypted bytes to `cloud-account.bin`; use a UUID sibling partial, rename atomically, and keep one internal promise queue. A failed/unavailable store never falls back to plaintext.

- [ ] **Step 4: Write failing state-machine tests**

Test these observable sequences:

```ts
expect(service.snapshot()).toEqual({
  status: "signed-out",
  profile: null,
  persistence: "encrypted",
  error: null,
});
```

Cover start login, busy login, cancellation, valid callback, state mismatch, exchange failure, profile failure, encrypted persistence, memory-only persistence, startup refresh, refresh-token rotation, network failure to `offline-cached`, invalid refresh to `expired` plus physical clear, logout revocation plus clear, shutdown rejecting new work, shutdown abort/drain, and progress events never containing tokens.

- [ ] **Step 5: Run service tests and verify RED**

Run: `npm test -- electron/cloud/cloud-account-service.test.ts`

Expected: FAIL because `CloudAccountService` does not exist.

- [ ] **Step 6: Implement the state machine**

Use this public interface:

```ts
export class CloudAccountService {
  initialize(): Promise<CloudAccountSnapshot>;
  snapshot(): CloudAccountSnapshot;
  startLogin(): Promise<{ status: "browser-opened" | "busy" | "unavailable" }>;
  handleCallback(rawUrl: string): Promise<CloudAccountSnapshot>;
  cancelLogin(): Promise<CloudAccountSnapshot>;
  refresh(): Promise<CloudAccountSnapshot>;
  logout(): Promise<CloudAccountSnapshot>;
  subscribe(listener: (snapshot: CloudAccountSnapshot) => void): () => void;
  shutdown(): Promise<void>;
}
```

Only one mutating operation runs at once. Clone and freeze snapshots before publishing. Preserve cached profiles only for network/unavailable errors; authentication rejection clears tokens and moves to `expired`.

- [ ] **Step 7: Run focused and lifecycle gates**

Run:

```bash
npm test -- electron/cloud/cloud-token-store.test.ts electron/cloud/cloud-account-service.test.ts electron/ai/temp-media-lease.test.ts electron/browser/session-manager.test.ts
npm run typecheck
```

Expected: all tests pass with no unhandled rejection or timer/listener leak.

- [ ] **Step 8: Commit Task 3**

```bash
git add electron/cloud/cloud-token-store.ts electron/cloud/cloud-token-store.test.ts electron/cloud/cloud-account-service.ts electron/cloud/cloud-account-service.test.ts
git commit -m "feat: persist cloud account sessions safely"
```

---

### Task 4: Add single-instance OAuth callback routing

**Files:**
- Create: `electron/cloud/oauth-callback-router.ts`
- Create: `electron/cloud/oauth-callback-router.test.ts`
- Create: `electron/cloud/cloud-account-runtime.ts`
- Create: `electron/cloud/cloud-account-runtime.test.ts`
- Modify: `electron/main-production.ts`
- Modify: `electron/main-runtime.ts`
- Modify: `electron/main-runtime.test.ts`

**Interfaces:**
- Consumes: `CloudAccountService.handleCallback`, Electron `app` single-instance/protocol methods, and trusted fixed scheme.
- Produces: early single-instance lock, exact callback forwarding, and cloud-account lifecycle hooks used by Task 7.

- [ ] **Step 1: Write failing callback-router tests**

Assert `extractOAuthCallback(argv)` returns one exact callback only. It must reject zero callbacks, multiple callbacks, lookalike schemes, encoded slashes, credentials, fragments, wrong host/path, and a callback embedded inside another argument.

- [ ] **Step 2: Run router tests and verify RED**

Run: `npm test -- electron/cloud/oauth-callback-router.test.ts`

Expected: FAIL because the router does not exist.

- [ ] **Step 3: Implement exact extraction**

Export:

```ts
export function extractOAuthCallback(argv: readonly string[]): string | null;
```

Accept only a complete argument whose parsed values are `protocol === "video-inspiration-radar:"`, `hostname === "oauth"`, `pathname === "/callback"`, empty credentials/hash, and exactly one `code` plus one `state` parameter.

- [ ] **Step 4: Write failing runtime ordering tests**

Use injected Electron app/database factories. Prove:

- `requestSingleInstanceLock()` occurs before database open;
- a failed lock quits without opening the database or registering IPC;
- packaged startup registers the protocol client;
- a second-instance callback reaches `handleCallback` exactly once;
- ordinary args and duplicate callbacks are ignored;
- protocol handling during shutdown is ignored;
- callback failure cannot prevent window focus or bounded shutdown.

- [ ] **Step 5: Run runtime tests and verify RED**

Run: `npm test -- electron/cloud/cloud-account-runtime.test.ts electron/main-runtime.test.ts`

Expected: target cases fail because the cloud runtime and early lock do not exist.

- [ ] **Step 6: Implement the runtime boundary**

Export:

```ts
export interface CloudAccountRuntime {
  initialize(): Promise<void>;
  routeSecondInstance(argv: readonly string[]): void;
  shutdown(): Promise<void>;
}
```

Refactor production startup so no database, credential store, browser context, or BrowserWindow is created before the single-instance decision. Keep callback parsing pure and service handling asynchronous with consumed rejections.

- [ ] **Step 7: Run startup gates**

Run:

```bash
npm test -- electron/cloud/oauth-callback-router.test.ts electron/cloud/cloud-account-runtime.test.ts electron/main-runtime.test.ts electron/windows-packaging.test.ts
npm run typecheck
```

Expected: all pass; existing startup/database lifecycle remains intact.

- [ ] **Step 8: Commit Task 4**

```bash
git add electron/cloud/oauth-callback-router.ts electron/cloud/oauth-callback-router.test.ts electron/cloud/cloud-account-runtime.ts electron/cloud/cloud-account-runtime.test.ts electron/main-production.ts electron/main-runtime.ts electron/main-runtime.test.ts
git commit -m "feat: route desktop oauth callbacks safely"
```

---

### Task 5: Expose strict IPC and add the software-account settings card

**Files:**
- Create: `electron/ipc/cloud-account-ipc.ts`
- Create: `electron/ipc/cloud-account-ipc.test.ts`
- Modify: `electron/preload.ts`
- Modify: `electron/preload.test.ts`
- Modify: `src/types/radar-api.d.ts`
- Create: `src/features/settings/SoftwareAccount.tsx`
- Create: `src/features/settings/SoftwareAccount.test.tsx`
- Modify: `src/app/App.tsx`
- Modify: `src/app/App.test.tsx`
- Modify: `src/styles/app.css`

**Interfaces:**
- Consumes: immutable `CloudAccountSnapshot` and `CloudAccountService` methods.
- Produces: `window.radar.cloudAccount` and a settings card independent from `PlatformAccounts`.

- [ ] **Step 1: Write failing IPC/preload tests**

Define channels:

```ts
const CLOUD_ACCOUNT_CHANNELS = {
  snapshot: "radar:cloud-account:snapshot",
  startLogin: "radar:cloud-account:start-login",
  cancelLogin: "radar:cloud-account:cancel-login",
  refresh: "radar:cloud-account:refresh",
  logout: "radar:cloud-account:logout",
  progress: "radar:cloud-account:progress",
} as const;
```

Every invoke has zero payload and rejects extra arguments. Trust is checked before arity. Progress sends only cloned snapshots to a non-destroyed sender and swallows sender-destroyed/send failures.

- [ ] **Step 2: Run bridge tests and verify RED**

Run: `npm test -- electron/ipc/cloud-account-ipc.test.ts electron/preload.test.ts`

Expected: FAIL because channels and bridge members are missing.

- [ ] **Step 3: Implement IPC, preload, and public types**

Add:

```ts
cloudAccount?: {
  snapshot(): Promise<CloudAccountSnapshot>;
  startLogin(): Promise<CloudAccountStartResult>;
  cancelLogin(): Promise<CloudAccountSnapshot>;
  refresh(): Promise<CloudAccountSnapshot>;
  logout(): Promise<CloudAccountSnapshot>;
  onProgress(listener: (snapshot: CloudAccountSnapshot) => void): () => void;
};
```

Do not expose raw callbacks, tokens, config, endpoints, or error details.

- [ ] **Step 4: Write failing UI tests**

Cover all six statuses, service-unavailable fallback when the bridge is missing, listener-before-snapshot race safety, login/cancel/refresh/logout actions, disabled duplicate actions, offline label, cached profile retention, and no impact on the platform-account buttons.

Required visible copy:

- `登录视频灵感雷达`
- `请在浏览器完成登录`
- `离线（上次同步）`
- `登录已过期，请重新登录`
- `软件账号服务暂时不可用`

- [ ] **Step 5: Run UI tests and verify RED**

Run: `npm test -- src/features/settings/SoftwareAccount.test.tsx src/app/App.test.tsx`

Expected: FAIL because `SoftwareAccount` is missing from settings.

- [ ] **Step 6: Implement the card and app integration**

Subscribe before fetching the initial snapshot; sequence requests so late responses cannot overwrite newer progress. Render initials rather than loading a remote avatar. Keep the existing platform card and local model card behavior unchanged.

- [ ] **Step 7: Run bridge/UI/adjacent gates**

Run:

```bash
npm test -- electron/ipc/cloud-account-ipc.test.ts electron/preload.test.ts src/features/settings/SoftwareAccount.test.tsx src/features/settings/PlatformAccounts.test.tsx src/app/App.test.tsx src/features/search/SearchPage.test.tsx
npm run typecheck
npm run build
```

Expected: all pass.

- [ ] **Step 8: Commit Task 5**

```bash
git add electron/ipc/cloud-account-ipc.ts electron/ipc/cloud-account-ipc.test.ts electron/preload.ts electron/preload.test.ts src/types/radar-api.d.ts src/features/settings/SoftwareAccount.tsx src/features/settings/SoftwareAccount.test.tsx src/app/App.tsx src/app/App.test.tsx src/styles/app.css
git commit -m "feat: add software account settings"
```

---

### Task 6: Provision Clerk and Vercel and freeze the public production configuration

**Files:**
- Create: `electron/cloud/cloud-account-production.json`
- Create: `electron/cloud/cloud-account-production-config.ts`
- Create: `electron/cloud/cloud-account-production-config.test.ts`
- Modify: `cloud/.env.example`
- Create or update through Vercel linkage: `cloud/.vercel/project.json` locally; keep it ignored unless the existing project policy explicitly tracks it.

**Interfaces:**
- Consumes: authenticated Vercel team `team_Wvaex201KZ5Tx15ncHrWvwsg`, Clerk Marketplace integration, and OAuth application public metadata.
- Produces: deployed `video-inspiration-radar-cloud`, fixed production public config, and Vercel environment variables.

- [ ] **Step 1: Write failing production-config tests**

Require this exact JSON shape:

```ts
interface CloudAccountPublicConfig {
  schemaVersion: 1;
  apiBaseUrl: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  redirectUri: "video-inspiration-radar://oauth/callback";
}
```

Tests reject HTTP, IP hosts, credentials, ports other than 443, queries/fragments, authorization/token endpoint hosts outside the issuer host, non-HTTPS API origin, path-bearing API base URL, unknown fields, and runtime environment override attempts.

- [ ] **Step 2: Run config tests and verify RED**

Run: `npm test -- electron/cloud/cloud-account-production-config.test.ts`

Expected: FAIL because the loader and asset do not exist.

- [ ] **Step 3: Implement the strict config loader with a test fixture**

The loader accepts a parsed unknown value only through an injected/test path. Production reads exactly `cloud-account-production.json` beside the compiled main module; it never reads endpoint/client configuration from `process.env` or command-line switches.

- [ ] **Step 4: Verify Vercel account and project state before mutation**

Use the Vercel plugin to list teams and projects. Confirm the selected team ID is `team_Wvaex201KZ5Tx15ncHrWvwsg` and no conflicting project named `video-inspiration-radar-cloud` exists. Do not print environment values.

- [ ] **Step 5: Create the Vercel project and Clerk Marketplace integration**

Create project `video-inspiration-radar-cloud` with repository root `cloud/`. Install Clerk through Vercel Marketplace so `CLERK_SECRET_KEY` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` are provisioned. If Vercel or Clerk presents an external authorization screen, pause only for the user to approve that screen, then continue without requesting or copying secret values into chat or logs.

- [ ] **Step 6: Configure Clerk as the desktop OAuth authorization server**

Create one public OAuth application named `视频灵感雷达 Windows`, enable PKCE, register exactly `video-inspiration-radar://oauth/callback`, and grant exactly `openid profile email`. Disable dynamic client registration. Record only the public Client ID, issuer, authorization endpoint, and token endpoint. Store the OAuth application ID only in Vercel as `CLERK_OAUTH_APPLICATION_ID`; do not add it to the desktop config.

- [ ] **Step 7: Deploy and verify the cloud resource service**

Deploy `cloud/` to Vercel Preview, validate `/api/v1/health`, then promote the tested deployment to Production. Verify that unauthenticated `/api/v1/me` and `/api/v1/logout` return 401 and do not expose headers, user existence, stack traces, request bodies, or environment details.

- [ ] **Step 8: Commit the fixed public config**

Populate `electron/cloud/cloud-account-production.json` with the actual public values. Run:

```bash
npm test -- electron/cloud/cloud-account-production-config.test.ts
npm --prefix cloud test
npm --prefix cloud run build
```

Expected: all pass and `rg -n "CLERK_SECRET_KEY|sk_(test|live)_" electron src cloud --glob '!cloud/.env.example'` finds no secret value.

- [ ] **Step 9: Commit Task 6**

```bash
git add electron/cloud/cloud-account-production.json electron/cloud/cloud-account-production-config.ts electron/cloud/cloud-account-production-config.test.ts cloud/.env.example
git commit -m "chore: configure production cloud account"
```

---

### Task 7: Wire the real service, shutdown, and E2E-only identity replacement

**Files:**
- Create: `electron/cloud/mock-cloud-account-service.ts`
- Create: `electron/cloud/mock-cloud-account-service.test.ts`
- Modify: `electron/main-production.ts`
- Modify: `electron/main.ts`
- Modify: `electron/main-runtime.ts`
- Modify: `electron/main-runtime.test.ts`
- Modify: `scripts/copy-electron-assets.mjs`
- Modify: `scripts/package-policy.mjs`
- Modify: `scripts/package-policy.test.mjs`
- Modify: `scripts/verify-package.mjs`
- Modify: `electron-builder.yml`
- Modify: `electron-builder.e2e.yml`

**Interfaces:**
- Consumes: production config, `CloudTokenStore`, `CloudHttpClient`, `CloudAccountService`, IPC registration, and callback runtime.
- Produces: real production wiring, deterministic E2E-only account behavior, ordered shutdown, and package policy.

- [ ] **Step 1: Write failing main-runtime tests**

Prove one service instance is shared by protocol routing and IPC, `initialize()` happens after `app.whenReady()` and before window creation, cloud initialization failure still creates the window in `unavailable`, and shutdown order is:

```text
stop new cloud IPC -> cloud shutdown/drain -> analysis/search/trending/export drain
-> platform SessionManager closeAll -> database close -> final app quit
```

- [ ] **Step 2: Run runtime tests and verify RED**

Run: `npm test -- electron/main-runtime.test.ts electron/cloud/cloud-account-runtime.test.ts`

Expected: FAIL because production wiring is absent.

- [ ] **Step 3: Implement production wiring**

Use `safeStorage`, `shell.openExternal`, the fixed production config, and `cloud-account.bin` under the application userData directory. Register cloud IPC before creating the window. Any caught initialization error becomes a sanitized `unavailable` snapshot; no error stack is sent to the renderer.

- [ ] **Step 4: Write and implement the E2E-only replacement**

The E2E-only service starts signed out, turns authenticated only after its explicit mock login action, returns this fixed profile, and persists no token:

```ts
{
  id: "user_e2e",
  displayName: "测试用户",
  maskedEmail: "t***@example.com",
  plan: "free",
  capabilities: ["cloudAccountV1"],
  updatedAt: "2026-08-18T00:00:00.000Z",
}
```

It is imported only by the E2E entry `electron/main.ts`, never by `main-production.ts`.

- [ ] **Step 5: Add asset and package-policy tests**

Tests must inspect the formal asar and fail if it contains `mock-cloud-account-service`, `user_e2e`, Clerk secret-key names with values, `.env`, source maps, cloud test/spec files, or endpoint override switches. They must also prove `cloud-account-production.json` exists and passes the strict loader.

- [ ] **Step 6: Implement asset copy and package policy**

Copy only the public JSON asset into production dist. Keep E2E-only output separate under `release-e2e`; no installer is produced from the E2E config.

- [ ] **Step 7: Run focused runtime/package gates**

Run:

```bash
npm test -- electron/cloud/mock-cloud-account-service.test.ts electron/main-runtime.test.ts electron/windows-packaging.test.ts scripts/package-policy.test.mjs
npm run typecheck
npm run build
```

Expected: source gates pass. Package verification is intentionally deferred until Task 8 creates fresh artifacts from this source.

- [ ] **Step 8: Commit Task 7**

```bash
git add electron/cloud/mock-cloud-account-service.ts electron/cloud/mock-cloud-account-service.test.ts electron/main-production.ts electron/main.ts electron/main-runtime.ts electron/main-runtime.test.ts scripts/copy-electron-assets.mjs scripts/package-policy.mjs scripts/package-policy.test.mjs scripts/verify-package.mjs electron-builder.yml electron-builder.e2e.yml
git commit -m "feat: wire cloud account runtime"
```

---

### Task 8: Complete UI workflows, live verification, packaging, and release evidence

**Files:**
- Create: `e2e/cloud-account.spec.ts`
- Modify: `e2e/packaged-release-basic.spec.ts`
- Create: `docs/verification/cloud-account.md`
- Modify: `docs/privacy.md`
- Modify: `docs/troubleshooting.md`
- Modify: `docs/verification/windows-packaging.md`
- Modify: `docs/handoff/PROJECT-HANDOFF.md`

**Interfaces:**
- Consumes: the complete cloud and desktop implementation plus live Vercel/Clerk configuration.
- Produces: tested source workflow, tested formal package isolation, manual live acceptance record, and current artifact hashes.

- [ ] **Step 1: Write the E2E-only cloud-account workflow test**

The test must cover signed out -> browser-opened UI -> authenticated profile -> app restart -> authenticated/offline-cached fixture -> logout -> signed out. It must also navigate between search/settings and prove the cloud listener remains correct without changing Douyin/Xiaohongshu statuses.

- [ ] **Step 2: Run E2E and verify RED**

Run: `npx playwright test e2e/cloud-account.spec.ts`

Expected: target assertions fail until the runtime/UI wiring is complete; locator-only failures are corrected without weakening business assertions.

- [ ] **Step 3: Make the minimal workflow fixes and verify GREEN**

Run: `npx playwright test e2e/cloud-account.spec.ts`

Expected: 1/1 passes with bounded app close and no teardown timeout.

- [ ] **Step 4: Extend formal-package negative smoke**

Launch the formal executable with all E2E/mock account switches and environment values. Assert software account remains signed out, both platform accounts remain logged out, no decoy token/profile file is written, and the formal database remains only under the standard userData root.

- [ ] **Step 5: Perform real Clerk/Vercel manual acceptance**

Using an isolated formal-package userData directory:

1. Sign in with a real test email through the system browser.
2. Confirm the callback returns to the same running instance.
3. Confirm the UI shows display name, masked email, `free`, and no token.
4. Restart and confirm encrypted refresh restores the account.
5. Disconnect the network and confirm `offline-cached` while local workflows remain enabled.
6. Reconnect, refresh, then log out and confirm `cloud-account.bin` is removed.
7. Revoke the Clerk grant and confirm the next refresh becomes `expired` and clears local tokens.
8. Inspect Vercel logs and confirm no user ID, email, token, callback URL, or body appears.

Record dates, Windows version, Vercel project/deployment IDs, Clerk environment (development or production), and pass/fail only; do not record credentials or tokens.

- [ ] **Step 6: Update user-facing verification and privacy docs**

Document software versus platform accounts, offline behavior, safeStorage fallback, logout/re-authentication, and troubleshooting for browser callback failure. Mark real email login and Windows protocol callback as verified only after Step 5 passes.

- [ ] **Step 7: Run the final serialized source gates**

Run:

```bash
npm test -- --maxWorkers=1
npm run typecheck
npm run build
npm --prefix cloud test
npm --prefix cloud run typecheck
npm --prefix cloud run build
npm run test:e2e
```

Expected: all test files pass, both builds exit 0, and source Electron E2E has no teardown error.

- [ ] **Step 8: Build and verify both Windows artifacts**

Run:

```bash
npm run package:win
npm run verify-package
npm run package:test
npm run verify-package:test
npx playwright test e2e/packaged-release-basic.spec.ts e2e/packaged-app.spec.ts e2e/cloud-account.spec.ts
```

Expected: formal verifier passes, E2E-only verifier passes, formal negative smoke passes, and packaged E2E workflows pass. Enumerate formal asar independently and require zero mock/test/spec/fixture/map/.env entries.

- [ ] **Step 9: Record artifact hashes and commit Task 8**

Calculate SHA-256 for the installer and formal executable only after all package tests pass. Update the packaging and handoff documents with the exact accepted source commit and hashes.

```bash
git add e2e/cloud-account.spec.ts e2e/packaged-release-basic.spec.ts docs/verification/cloud-account.md docs/privacy.md docs/troubleshooting.md docs/verification/windows-packaging.md docs/handoff/PROJECT-HANDOFF.md
git commit -m "docs: verify cloud account release"
git status --short
git diff HEAD^ HEAD --check
```

Expected: commit succeeds, tracked worktree is clean, and diff check is clean.

---

## Plan Completion Criteria

- Cloud `/api/v1/me` accepts only Clerk OAuth access tokens with `profile` and `email` scopes and returns strict schema v1.
- The desktop uses PKCE and a system browser, validates one-time callbacks, and stores no client secret.
- Tokens never enter renderer state or logs; refresh persistence is encrypted or disabled.
- Cloud account failure does not affect local platform/account/business workflows.
- Formal package cannot enable mocks and contains no test identity artifacts.
- Automated source, cloud, runtime, E2E, package, and verifier gates pass.
- Real Clerk/Vercel sign-in, restart refresh, offline mode, revoke, logout deletion, Windows callback, and log privacy have recorded manual evidence.
