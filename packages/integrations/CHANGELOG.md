# @mariachi/integrations

## 0.4.0

### Patch Changes

- 768c243: Hardening for requests to other services.
  - Ids: `pathSegment` (`@mariachi/core`) turns an id into one segment of a request's path. It
    percent-encodes it and refuses an empty id, `.` and `..` with a `ValidationError`
    (`validation/invalid-input`) before anything is sent. The clients use it wherever a value goes into a
    path; an ordinary id is sent as before.
  - Redirects: `providerRequest`, and the other calls that carry a credential, don't follow redirects. One
    is a failed call: `<integration>/redirected` from `providerRequest`, which isn't retried. If a base URL
    you set answers with a redirect, set the address it points to. Downloads of Zoom recordings and Google
    Drive files still follow theirs, and the credential isn't sent on to another origin.
    The AI adapters (Anthropic, OpenAI, Google) refuse one too, with `ai/redirected`: Anthropic's and
    Google's keys ride in headers fetch would carry to another origin. A Google Drive upload's resumable
    PUT isn't followed either.
  - `@mariachi/integrations/testing` has `localProvider`, a provider on a local port, and `assertPathId`, a
    check for an operation that puts an id in its path.

- Updated dependencies [3c6e48d]
- Updated dependencies [768c243]
  - @mariachi/core@0.4.0
  - @mariachi/communication@0.4.0
  - @mariachi/database@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/communication@0.3.0
- @mariachi/core@0.3.0
- @mariachi/database@0.3.0

## 0.2.0

### Minor Changes

- a35a42c: New: `@mariachi/billing-paypal`, PayPal behind the billing port. `createPayPalBillingAdapter` lets `DefaultBilling` take one-time payments as orders the buyer approves and the server captures, subscriptions on billing plans with an approval link, refunds, plans and pause/resume/cancel; what PayPal can't do fails with `billing/not-supported`. `createPayPal` has PayPal's own operations (`ctx` first, OAuth token cached, `PayPal-Request-Id` on every create, capture and refund), deliveries are checked locally against PayPal's certificate and go through `createBillingWebhookHandler` (`payPalSignature(headers)`; the adapter's `normalizeWebhook` reads each event's state again from PayPal's API) or `WebhookServer` (`payPalWebhookAuth`), and `testing` has a fake and a delivery signer. Built from its `contract.json`. Contracts gain the `rsa-sha256-certificate` webhook scheme.

  Subscription payments (`PAYMENT.SALE.COMPLETED`, `.REFUNDED`, `.REVERSED`) re-read the sale and its subscription from PayPal and report `subscription.synced` with `payment.succeeded` or `charge.refunded`, so renewals move `currentPeriodEnd` and a past-due subscription recovers. Through the billing handler a delivery's event id is its signed `PAYPAL-TRANSMISSION-ID`, not the unsigned body `id`, and transmissions more than four days off are refused by default (`webhookToleranceSeconds`).

- a162135: Integrations: one way to call a provider. `callProvider` and `providerRequest` give every call one CLIENT span with a fixed set of attributes, the calls and duration metrics, and retries of rate limits and outages that honour `Retry-After`, never waiting longer than `retry.maxDelayMs` (10 s by default: a provider asking for longer fails at once, with `retryAfterMs` set) or past the caller's `signal`. `ProviderError` carries one of seven categories. `@mariachi/integrations/testing` has `scriptedFetch` and `assertProviderSpans`.

  Core: `TracerAdapter.startSpan` takes an optional `{ kind }`, and `Span` an optional `addEvent`. The OpenTelemetry and test tracers support both.

- 1f0dd86: Connections: an end user's own account at a provider. `Connections` runs the OAuth authorization-code
  flow with PKCE and a signed, single-use, expiring `state`; keeps the user's tokens encrypted with
  `@mariachi/encryption` in the app's database (`integrationConnectionsTable` and
  `integrationAuthorizationsTable` from `@mariachi/integrations/schema`, `DrizzleConnectionStore` from
  `/postgres`); refreshes an access token before it expires, one refresh at a time per connection across
  processes; marks a connection `needs-reconnect` when the provider refuses its refresh token; and
  revokes the grant at the provider on disconnect. It is a `CredentialResolver`, the interface a
  per-user client takes as `deps.credentials`, whose `connectionId` becomes
  `mariachi.integration.connection` on the call's span. `registerConnectionProcedures` and
  `ConnectionsController` (`/http`) give the routes. The contract's `credentials.oauth` gains
  `revokeUrl`.

  A signed-in user resolves or invalidates only their own connection by id: another user's fails as
  `integrations/connection-not-found`; a context with no user resolves any in its tenant. The refresh
  margin is capped at half a token's lifetime (the new nullable `issued_at` column), and a token answer
  with `expires_in: 0` is an unknown expiry, so a rotated refresh token in it is still stored.

- df5679e: Integration contracts: `contract.json` is the source of truth for each provider package. `ContractSchema` and its JSON Schema (`@mariachi/integrations/contract.schema.json`), `checkSetting` for a setting's value per environment, `settingsFromEnv`, and `@mariachi/integrations/codegen`, which `pnpm integrations:generate` runs to write each package's `src/generated.ts` (checked by `pnpm docs:check`).

### Patch Changes

- Updated dependencies [fb0b344]
- Updated dependencies [0f99b77]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
  - @mariachi/core@0.2.0
  - @mariachi/database@0.2.0
  - @mariachi/communication@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [f04e223]
- Updated dependencies [0964659]
- Updated dependencies [8486aa5]
- Updated dependencies [867c6ca]
  - @mariachi/core@0.1.1

## 0.1.0

### Minor Changes

- 662ccc5: Finish the domain packages, verified with integration tests against Postgres, Redis, Typesense and MinIO, and contract suites shared by the real adapters and the test doubles. The Phase 6 packages move from alpha to beta.

  Breaking changes:
  - audit: `AuditQuery.find` and `findByResource` take `ctx` first; `RepositoryAuditQuery` no longer takes a context in its constructor. Reads are scoped to `ctx.tenantId`. The canonical hash form now sorts keys and includes `ipAddress` and `userAgent`, so chains written before this release don't verify.
  - notifications: `InAppNotificationStore.markRead(id, userId)` requires the recipient. `NotificationQueue.enqueue(ctx, name, data, { dedupKey })` matches `DefaultJobs.enqueue`. `DeliveryStore` keeps one row per notification and channel (`get`, `updateByExternalId`). Email template values are HTML-escaped; use `{{{name}}}` for raw HTML.
  - ai: `ai_sessions.id` and `ai_messages.session_id` are text, and `ai_messages` gains `position`. Unknown models cost 0 (with a warning) instead of `gpt-4o-mini` rates, and `costTable` merges over the defaults.
  - search: `SearchField.type` is a closed union (arrays allowed). `default_sorting_field` is only set from `SearchIndex.defaultSortingField`.
  - integrations: `IntegrationRegistry.register` throws when a listed function has no handler, or the integration is already registered.
  - rate-limit: an unknown explicit tier name throws `rate-limit/unknown-tier` instead of falling back to `default`. Fixed-window counters move to a hash (existing counters reset once).
  - core: new HTTP mappings for `rate-limit/backend-failed` (503), `rate-limit/unknown-tier` (500), `auth/unknown-role` (400), `storage/invalid-signature` (403), `search/missing-query-fields` (400), `integrations/invalid-signature` (401) and upstream AI and integration failures (502).

  Added: `DrizzleAuditLog` with a database-backed hash chain, `verifyChain`, retention and export; `DrizzleApiKeyStore`, `DrizzleRoleStore.defineRole` and DB-backed RBAC permissions; `AnthropicAdapter` (`@mariachi/ai/anthropic`) and cross-provider fallback for generate and stream; `ai.costTable`, `ai.fallbackModels` and `ai.anthropicApiKey` config; feature flag writes and tenant overrides; billing plan mirroring (`syncPlans`, `price.*` webhooks); `DefaultRateLimiting.consumeTier` and `resolveTier`; `notificationJobSchema`; `resolveTenantCredential(..., { fallbackToGlobal: false })`; `ctx.request.rawBody` in facade handlers for local signed-URL uploads.

  Fixed: concurrent auth webhook deliveries could both claim an event; API key rotation could leave a tenant without a key; notification retries multiplied between the queue and the service and duplicated deliveries; S3 `putStream` failed for streams of unknown length; Typesense index creation failed with a sort field, alias schemas were lost on restart, and reindexing leaked collections; string search filters weren't quoted; `reset` didn't clear fixed-window limits; token-bucket `retryAfterMs` reported the whole window; prompt versions sorted as strings.

- 662ccc5: Complete the domain packages: billing replay and automatic idempotency keys, notification dispatch, AI sessions with budgets and fallback, append-only audit chaining, database-backed RBAC and API key rotation, and the storage, search, rate-limit, and integration gaps.

### Patch Changes

- Updated dependencies [2fd4011]
- Updated dependencies [bb7f53a]
- Updated dependencies [6ad742b]
- Updated dependencies [92577a6]
- Updated dependencies [47f9687]
- Updated dependencies [da7d762]
- Updated dependencies [662ccc5]
- Updated dependencies [fcdeb4e]
- Updated dependencies [ea2f8fc]
- Updated dependencies [662ccc5]
- Updated dependencies [879b40f]
  - @mariachi/core@0.1.0
