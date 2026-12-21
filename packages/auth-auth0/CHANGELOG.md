# @mariachi/auth-auth0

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
  - @mariachi/auth-oidc@0.4.0
  - @mariachi/server@0.4.0
  - @mariachi/webhooks@0.4.0

## 0.3.0

### Patch Changes

- @mariachi/auth@0.3.0
- @mariachi/auth-oidc@0.3.0
- @mariachi/core@0.3.0
- @mariachi/integrations@0.3.0
- @mariachi/server@0.3.0
- @mariachi/webhooks@0.3.0

## 0.2.0

### Minor Changes

- 750e6b4: New: `@mariachi/auth-auth0`, Auth0 behind the auth port, built from its `contract.json`. `createAuth0Auth` verifies the tenant's tokens (issuer `https://<domain>/`, its JWKS, the API identifier or client ID as audience) through `@mariachi/auth-oidc`; `createAuth0IdentityClient` is the `IdentityClient` on Universal Login with PKCE, the password-realm and passwordless email-code grants, refresh-token revocation, Auth0's password-reset email and, with a Machine to Machine application, users on the Management API (its token cached until near expiry), every call through `providerRequest`; `auth0LogoutUrl` ends the browser's Auth0 session; `Auth0WebhookController` and `auth0WebhookAuth` receive event streams by their bearer token, normalized to `user.created`, `user.updated` and `user.deleted`; and `/testing` has an in-memory `IdentityClient`, a token signer and event stream deliveries.

### Patch Changes

- Updated dependencies [bf87e7c]
- Updated dependencies [4e28be9]
- Updated dependencies [a35a42c]
- Updated dependencies [fb0b344]
- Updated dependencies [c429582]
- Updated dependencies [a162135]
- Updated dependencies [1f0dd86]
- Updated dependencies [df5679e]
- Updated dependencies [72a1580]
  - @mariachi/auth-oidc@0.2.0
  - @mariachi/auth@0.2.0
  - @mariachi/integrations@0.2.0
  - @mariachi/core@0.2.0
  - @mariachi/webhooks@0.2.0
  - @mariachi/server@0.2.0
