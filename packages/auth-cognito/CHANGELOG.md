# @mariachi/auth-cognito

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

- b943304: New `@mariachi/auth-cognito`: an Amazon Cognito user pool as the auth port's provider. `createCognitoAuth` verifies ID and access tokens against the pool's JWKS (RS256, the pool's issuer, `token_use`, and `aud` or `client_id` for the app client), mapping `cognito:groups` to roles and `scope` to scopes. `createCognitoIdentityClient` implements `IdentityClient`: managed login (`authorizationUrl` with PKCE, `exchangeCode`, `refresh` and `signOut` with token revocation at the pool's domain, plus `logoutUrl`), password sign-in through InitiateAuth `USER_PASSWORD_AUTH` with `SECRET_HASH` for a confidential client, and users through the admin API (AdminGetUser, ListUsers, AdminCreateUser, AdminSetUserPassword, AdminDeleteUser), signed with SigV4 by `@aws-sdk/client-cognito-identity-provider`, an optional peer. Every call goes through `callProvider`, settings come from `contract.json` (`COGNITO_REGION`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_CLIENT_SECRET`, `COGNITO_DOMAIN`, and optional AWS keys), and `@mariachi/auth-cognito/testing` has a token issuer and an in-memory client for an app's tests. Cognito sends no webhooks (it runs Lambda triggers), so there is no webhook handler; password resets and email codes fail with `auth/not-supported`.

  A `custom:` `tenantClaim` or `externalIdAttribute` is refused with `ConfigError` `cognito/user-writable-attribute` unless the app passes `trustCustomAttributes: true` (users can write their own custom attributes unless the attribute is removed from every app client's write attributes). Admin calls Cognito can't recognise as a repeat (AdminCreateUser) aren't retried after an outage, only after a rate limit.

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
