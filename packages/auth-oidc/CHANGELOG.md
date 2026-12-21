# @mariachi/auth-oidc

## 0.4.0

### Patch Changes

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

- c34d708: New package: `@mariachi/auth-oidc`, an `AuthProvider` for any identity provider that issues standard
  OpenID Connect tokens (Auth0, Amazon Cognito, Keycloak, Microsoft Entra ID, Okta, Firebase Auth, or
  your own). `createOidcAuth({ issuer, audience })` finds the signing keys through the issuer's
  discovery document (which must name the same issuer), verifies the signature, `iss`, `aud`, `exp` and
  `nbf` with asymmetric algorithms only, and maps `sub`, a tenant claim, role claims and scope claims
  onto `ResolvedIdentity`. Claims are configurable by name or function; `audience` is required (`null`
  only for tokens that carry none, and then `validate` is required too). Every URL involved must be
  `https://` except on the local machine; `requireTokenType` can demand a `typ` such as `at+jwt`;
  roles join the scopes only with `rolesAsScopes`.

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
