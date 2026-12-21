# @mariachi/auth-workos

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
  - @mariachi/auth@0.4.0
  - @mariachi/integrations@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/auth@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0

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
  - @mariachi/auth@0.2.0
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [df09ec1]
- Updated dependencies [f04e223]
- Updated dependencies [0964659]
- Updated dependencies [8486aa5]
- Updated dependencies [867c6ca]
  - @mariachi/auth@0.1.1
  - @mariachi/core@0.1.1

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

- 35dc946: `IdentityClient` in `@mariachi/auth`: the calls an app's own backend makes to its identity provider (password sign-in, the social sign-in redirect and code exchange, refresh, sign-out, user lookups), so an app can switch providers by configuration. New `@mariachi/auth-workos`: WorkOS AuthKit token verification (JWKS, issuer, `client_id`, or `audience` for MCP tokens), `WorkOS-Signature` webhooks, and `createWorkOSIdentityClient` on `@workos-inc/node` (an optional peer). `@mariachi/auth-fusionauth` adds `createFusionAuthIdentityClient` and `fusionAuthEmailVouched`; its existing exports are unchanged.
- 37e3d31: `IdentityClient`: email codes (`startEmailCode`, `signInWithEmailCode`), finishing a sign-in held at email verification (`pendingVerificationCode`, `verifyEmailAndSignIn`), `resetPassword` and `setPassword`. `sendPasswordReset` now returns who sends the email: `{ deliveredBy: 'app', token, url }` (the app emails it), `'provider'`, or `'nobody'` (no such account). `@mariachi/auth-workos` gains `emailsSentBy` (`'app'` by default: WorkOS's own emails off). FusionAuth implements the codes with its passwordless API and `setPassword` with the User API; held sign-ins and app-side resets stay FusionAuth's own (`auth/not-supported`).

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
  - @mariachi/core@0.1.0
  - @mariachi/auth@0.1.0
