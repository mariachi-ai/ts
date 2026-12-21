# @mariachi/auth-clerk

## 0.4.0

### Patch Changes

- Updated dependencies [3c6e48d]
- Updated dependencies [768c243]
  - @mariachi/core@0.4.0
  - @mariachi/auth@0.4.0
  - @mariachi/integrations@0.4.0
  - @mariachi/server@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/auth@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/server@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- bf87e7c: The five existing auth adapters call their providers through `callProvider`: one CLIENT span per call
  (`workos authenticate.password`, `fusionauth users.get`, `clerk jwks.get`, `gotrue settings.get`,
  `oidc discovery.get`), the calls and duration metrics, and retries of rate limits and outages (a
  POST or PATCH only of a rate limit). No method or signature an app calls changes, but the retries
  add latency where there was none: a rate-limited or unavailable call now waits and tries again
  (up to 10 seconds between attempts by default) before it fails.
  - Waits are bounded by the caller's deadline: key and discovery fetches pass their timeout signal
    (`jose`'s JWKS timeout, discovery's five seconds, `goTrueVerifiedEmail`'s `timeoutMs`), so no retry
    waits past it. The identity clients' calls (FusionAuth and WorkOS sign-in and users) hold a user's
    request open, so they wait at most two seconds between attempts: a provider that asks for longer
    (`Retry-After`) fails at once as `auth/rate-limited`. `deps.retry.maxDelayMs` overrides either.
  - Each factory and constructor takes an optional last argument, the container's tracer and metrics
    (`createWorkOSIdentityClient(config, { tracer, metrics })`); without it, spans go through
    `@opentelemetry/api` when it's installed.
  - Errors are still the port's `AuthError`s, now with the provider's `status` and `category` in their
    metadata.
  - Key fetches done by `jose` go through it too (its `customFetch`); checking a token against keys in
    hand calls nothing. Clerk now fetches the instance's keys itself (`GET /v1/jwks`, cached five
    minutes, an unknown key refetched at most every five seconds) and checks tokens with Clerk's own
    `verifyJwt`; with `jwtKey` it is unchanged and calls nothing.
  - The WorkOS SDK's own retries are off (`maxRetries: 0`), so retries are `callProvider`'s and show on
    the span.
  - `@mariachi/auth-oidc` takes `{ integration }` in its deps, so an adapter built on it names its key
    fetches (`auth0 jwks.get`).
  - Each package has a `contract.json` (also exported as `./contract.json`) and exports the generated
    `settings`, `operations` and `envNames`.

### Patch Changes

- Updated dependencies [4e28be9]
- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
- Updated dependencies [72a1580]
  - @mariachi/auth@0.2.0
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/webhooks@0.2.0
  - @mariachi/server@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [df09ec1]
- Updated dependencies [f04e223]
- Updated dependencies [0964659]
- Updated dependencies [8486aa5]
- Updated dependencies [867c6ca]
- Updated dependencies [aea145a]
  - @mariachi/auth@0.1.1
  - @mariachi/core@0.1.1
  - @mariachi/server@0.1.1
  - @mariachi/webhooks@0.1.1

## 0.1.0

### Minor Changes

- 27ab7f7: An audit of the four provider packages against two rules: webhook dedup uses only signed material,
  and a tenant is authenticated.

  `@mariachi/auth-clerk`:
  - `ClerkWebhookAuth` returns the Svix id as the event id, so `WebhookServer` deduplicates Clerk
    deliveries. It put the id in `metadata` only, and nothing was deduplicated.
  - `ClerkWebhookHandler` sets `tenantId` from the signed body for organization events.
  - `verify` returns `roles` (`org_role`), `org_permissions` among the scopes, and the verified
    payload in `claims`; `clerkIdentity` exports the mapping.
  - `createClerkMiddleware` is now the framework's `createAuthMiddleware`, so the claims reach
    `ctx.jwtClaims` and tenancy's `jwt-claim` strategy. Its own copy dropped them.

  `@mariachi/auth-workos`: the webhook handler accepts several secrets during a rotation
  (`secret: string | string[]`), and checks the signature over the timestamp exactly as sent.

  `@mariachi/auth-gotrue`: hooks are checked over the timestamp exactly as sent.

  `@mariachi/auth-fusionauth`: `verify` returns the verified payload in `claims`. The `issuer` option's
  comment said it defaulted to the server URL; it isn't checked unless set, and now says so, and the
  provider warns once when built without one (through `logger` if given).

  All four providers' `verify`, and `createAuthWebhookDispatcher`, refuse a tenant in the reserved
  personal-tenant namespace (`user.`).

- 662ccc5: Harden the framework core: architecture, security, data, async, HTTP, CLI and docs.

  Breaking changes to migrate:
  - **Communication**
    - The call signature is now `communication.call(ctx, name, input)`, with `ctx` first.
    - Procedures register as `register(name, { schema: { input, output }, handler })`.
    - Duplicate names throw `communication/duplicate-procedure`.
    - Declare procedure types with `declare module '@mariachi/communication' { interface Procedures { ... } }`.
  - **Dependency injection**
    - Abstract services take an explicit `deps` or instrumentation object instead of reading the global container in their constructors.
    - Container keys are typed (`createKey<T>()`, `KEYS`).
  - **Config**
    - Importing `@mariachi/config` no longer loads `.env`. Pass `loadConfig({ dotenv: true })` or load it yourself.
    - Invalid config throws `ConfigError`.
  - **HTTP**
    - The api-facade stub auth strategies, the auth resolver and `createRouter` are removed. Use `bearerStrategy`, `apiKeyStrategy`, `serviceTokenStrategy` or `hmacSignatureStrategy`, or use `SignatureAuthController` for webhooks.
    - Controller routes declare Zod schemas and are prefixed automatically.
    - Health and OpenAPI routes live under the server prefix, for example `/api/health/ready`.
    - Errors use the JSON error envelope.
  - **Database**
    - A repository with a `tenantColumn` throws when `ctx.tenantId` is missing, unless the call goes through `crossTenant()`.
    - Database failures throw `DatabaseError`.
    - Migrations are generated from `defineTable` schemas with `mariachi db generate`.
  - **Jobs**
    - `enqueue` and `enqueueWithDedup` take `ctx` first. Job data travels in a context envelope.
    - `start()` prunes schedules that the current process didn't register.
  - **Events**
    - `traceId` and `tenantId` travel on the envelope, not in the payload.
    - For at-least-once delivery, use the Redis Streams adapter or the outbox.
  - **Encryption**
    - Ciphertexts use the new `mx1:` envelope, which records the key id and supports associated data.
    - Values written by earlier versions can't be read. Decrypt them with the old version and re-encrypt them.
  - **Tenancy**
    - The authenticated tenant is authoritative. A header that names another tenant throws `tenancy/mismatch`, which maps to HTTP 403.
  - **`@mariachi/create` and the CLI**
    - Generators target the `src/` project layout created by `mariachi init` and use the current APIs.
    - The generator API is `generateEntity`, `generateService`, `generateController`, `generateJob` and `generateIntegration`.
    - The Handlebars dependency is removed.
    - `mariachi validate` rules have new names (list them with `mariachi validate --list`).
  - **Docs**
    - The docs are consolidated in `@mariachi/core/docs`, and the `.mariachi/` copies are removed.
    - The package catalog is generated from `package.json` metadata.

### Patch Changes

- Updated dependencies [2fd4011]
- Updated dependencies [03f68ae]
- Updated dependencies [bb7f53a]
- Updated dependencies [b402753]
- Updated dependencies [27ab7f7]
- Updated dependencies [35dc946]
- Updated dependencies [6ad742b]
- Updated dependencies [92577a6]
- Updated dependencies [47f9687]
- Updated dependencies [da7d762]
- Updated dependencies [662ccc5]
- Updated dependencies [fcdeb4e]
- Updated dependencies [37e3d31]
- Updated dependencies [ea2f8fc]
- Updated dependencies [8a56f66]
- Updated dependencies [662ccc5]
- Updated dependencies [662ccc5]
- Updated dependencies [879b40f]
- Updated dependencies [690e674]
- Updated dependencies [b65120a]
- Updated dependencies [4d6e1e2]
  - @mariachi/core@0.1.0
  - @mariachi/auth@0.1.0
  - @mariachi/server@0.1.0
  - @mariachi/webhooks@0.1.0
